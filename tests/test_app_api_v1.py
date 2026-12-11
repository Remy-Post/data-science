"""API v1 (app/api/v1): live outcomes and scoring, the other payloads, the contract and the static copy.

Sections 1-5 test the pure logic (filing rule, scoring, price paths, caches, publish fallbacks) on small
hand-made fixtures. They need only pandas, so CI runs them. Sections 6-9 run the real committed data
through the real router and check the OpenAPI contract; they skip when FastAPI/pydantic/httpx are missing
(CI installs requirements.txt without them), including the "OpenAPI is current" test. Nothing here calls
the network or starts a job, and the persistent cache is redirected to a temporary folder.
"""
from __future__ import annotations

import importlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from pathlib import Path

import pandas as pd
import pytest

from app.api import data, publish
from app.api.v1 import cache, companies, live, paths, sources, surface
from src.config import PROCESSED

ROOT = Path(__file__).resolve().parents[1]
NOW = datetime(2026, 11, 14, 15, 0, tzinfo=timezone.utc)


def _locked_counts(path=None):
    """(prediction ids, locked reports) in the predictions file as it is now, so a test does not go stale each day the bot adds rows."""
    import csv
    with open(path or live.PREDICTIONS, newline="") as f:
        rows = list(csv.DictReader(f))
    return len({r["prediction_id"] for r in rows}), len({(r["ticker"], r["report_date"]) for r in rows})
HAVE_WEB = all(importlib.util.find_spec(m) for m in ("pydantic", "fastapi", "httpx"))
web = pytest.mark.skipif(not HAVE_WEB, reason="fastapi/pydantic/httpx not installed (CI installs requirements.txt only)")
ENDPOINT_MODELS = {"meta": "Meta", "live": "LivePayload", "companies": "CompaniesPayload", "events": "EventsPayload",
                   "validation": "ValidationPayload", "report": "ReportPayload", "surface": "SurfacePayload",
                   "health": "HealthPayload"}


@pytest.fixture(scope="module", autouse=True)
def isolated_cache(tmp_path_factory):
    """The surface grid and the last-good v1 copy persist in a cache folder: use a temporary one."""
    mp = pytest.MonkeyPatch()
    mp.setenv("EARNINGS_CACHE_DIR", str(tmp_path_factory.mktemp("cache")))
    yield
    mp.undo()


@pytest.fixture(scope="module")
def models():
    pytest.importorskip("pydantic")
    return importlib.import_module("app.api.v1.models")


def skipped_row_warnings(payload) -> list[str]:
    """The payload's warnings about malformed filing rows. Tests about those rows assert on these alone: the
    real filing list keeps growing, and any row accepted after the fixed build time NOW adds a (correct)
    'dated after the build time' warning that is no business of theirs."""
    return [w for w in payload.warnings if "were malformed and were skipped" in w]


# ======================================================================== 1. the filed reaction day
def filings(*rows) -> pd.DataFrame:
    """Item 2.02 filings in the shape of `live.load_filings`: (tickers, acceptance_utc)."""
    return pd.DataFrame({
        "tickers": [frozenset(r[0].split()) for r in rows], "accession": [f"acc{i}" for i in range(len(rows))],
        "acceptance_utc": [r[1] for r in rows],
        "accepted": [pd.Timestamp(r[1]) for r in rows]})


LOCK = pd.Timestamp("2026-11-10T18:00:00Z")


class CountsCopies:
    """Stands for the thousands of accession numbers `load_filings` keeps in `filings.attrs`: counts deep copies."""

    copies = 0

    def __deepcopy__(self, memo):
        CountsCopies.copies += 1
        return self


def test_matching_a_ticker_to_its_filings_does_not_copy_the_whole_filing_list_attrs_for_every_row():
    # pandas deep-copies `attrs` into every row `iterrows` makes; with the accession set in attrs that copy was
    # two thirds of the live build (1.55 s -> 0.56 s). The matched rows must carry no attrs.
    rows = [("CSCO", f"2026-11-{day:02d}T21:06:00Z") for day in range(1, 29)] * 3
    f = filings(*rows, ("AMAT", "2026-11-12T21:00:00Z"))
    f.attrs["accessions"] = CountsCopies()
    CountsCopies.copies = 0
    found = list(live.in_window(f, "CSCO", date(2026, 11, 12)))
    assert [row["acceptance_utc"][:10] for row, _ in found] == sorted(f"2026-11-{d:02d}" for d in range(8, 17) for _ in range(3))
    assert CountsCopies.copies < 10, CountsCopies.copies                  # a few per call, never one per filing row (84 here)


def test_cisco_filed_after_the_close_a_day_late_moves_to_the_next_session(cal):
    # Expected Wed 2026-11-11 after the close; the 8-K was accepted Thu 2026-11-12 21:06 UTC = 16:06 ET.
    f = filings(("CSCO", "2026-11-12T21:06:24Z"))
    r = live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal)
    assert r["session"] == "after_close"
    assert r["report_date"] == date(2026, 11, 12)
    assert r["reaction_day"] == date(2026, 11, 13)          # expected day was 2026-11-12


def test_a_filing_on_the_expected_day_confirms_it(cal):
    f = filings(("AMAT", "2026-11-12T21:02:46Z"))
    r = live.filed_release(f, "AMAT", date(2026, 11, 12), LOCK, cal)
    assert r["reaction_day"] == date(2026, 11, 13)


def test_pre_market_filing_reacts_the_same_day_and_a_weekend_one_rolls_to_monday(cal):
    f = filings(("CEG", "2026-11-09T11:53:11Z"), ("ZZZ", "2026-11-14T15:00:00Z"))      # Mon 06:53 ET; Sat 10:00 ET
    lock = pd.Timestamp("2026-11-06T22:00:00Z")
    r = live.filed_release(f, "CEG", date(2026, 11, 9), lock, cal)
    assert (r["session"], r["reaction_day"]) == ("pre_market", date(2026, 11, 9))
    assert live.filed_release(f, "ZZZ", date(2026, 11, 13), lock, cal)["reaction_day"] == date(2026, 11, 16)


def test_an_intraday_filing_reacts_the_same_session(cal):
    f = filings(("AAA", "2026-11-12T15:00:00Z"))                                        # Thu 10:00 ET
    r = live.filed_release(f, "AAA", date(2026, 11, 12), LOCK, cal)
    assert (r["session"], r["reaction_day"]) == ("intraday", date(2026, 11, 12))


def test_a_filing_the_evening_before_a_holiday_reacts_after_the_holiday(cal):
    # Wed 2026-11-25 17:00 ET; Thanksgiving Thu 11-26 is closed, so the reaction day is Fri 11-27.
    f = filings(("AAA", "2026-11-25T22:00:00Z"))
    r = live.filed_release(f, "AAA", date(2026, 11, 25), LOCK, cal)
    assert (r["session"], r["reaction_day"]) == ("after_close", date(2026, 11, 27))


def test_early_close_day_after_thanksgiving_closes_at_one_pm(cal):
    # Fri 2026-11-27 closes at 13:00 ET: 12:30 is still the session, 13:30 reacts on Monday.
    before = filings(("AAA", "2026-11-27T17:30:00Z"))
    after = filings(("AAA", "2026-11-27T18:30:00Z"))
    assert live.filed_release(before, "AAA", date(2026, 11, 27), LOCK, cal)["reaction_day"] == date(2026, 11, 27)
    r = live.filed_release(after, "AAA", date(2026, 11, 27), LOCK, cal)
    assert (r["session"], r["reaction_day"]) == ("after_close", date(2026, 11, 30))


def test_a_filing_accepted_before_the_lock_never_counts(cal):
    f = filings(("CSCO", "2026-11-10T17:59:59Z"))
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal) is None
    f = filings(("CSCO", "2026-11-10T18:00:00Z"))                                       # not strictly after
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal) is None


def test_a_filing_more_than_four_days_from_the_expected_date_does_not_count(cal):
    f = filings(("CSCO", "2026-11-16T21:00:00Z"))                                       # 5 days after 11-11
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal) is None
    f = filings(("CSCO", "2026-11-15T21:00:00Z"))                                       # Sunday, 4 days
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal)["reaction_day"] == date(2026, 11, 16)


def test_the_earliest_qualifying_filing_wins_and_other_tickers_are_ignored(cal):
    f = filings(("CSCO", "2026-11-13T21:00:00Z"), ("CSCO", "2026-11-12T21:06:24Z"), ("AAPL", "2026-11-11T21:00:00Z"))
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal)["accepted_utc"] == "2026-11-12T21:06:24Z"
    assert live.filed_release(f, "NVDA", date(2026, 11, 11), LOCK, cal) is None


def test_a_dual_class_filing_matches_either_ticker(cal):
    f = filings(("GOOG GOOGL", "2026-11-11T21:01:33Z"))                                 # 16:01 ET, just after the close
    assert live.filed_release(f, "GOOGL", date(2026, 11, 11), LOCK, cal)["reaction_day"] == date(2026, 11, 12)
    assert live.filed_release(f, "GOOG", date(2026, 11, 11), LOCK, cal) is not None


FILINGS_CSV = ("tickers,form,accession,acceptance_utc,items\n"
               "AAA,8-K,a1,2026-11-05T21:00:00Z,\"2.02,9.01\"\n"
               "BBB,8-K,a2,2026-11-05T21:00:00Z,\"5.02\"\n"
               "CCC,8-K/A,a3,2026-11-05T21:00:00Z,\"2.02\"\n"
               "DDD,8-K,a4,2026-11-05T21:00:00Z,\"12.02\"\n")


def test_load_filings_keeps_only_item_202_eight_ks_not_amendments(tmp_path):
    path = tmp_path / "f.csv"
    path.write_text(FILINGS_CSV)
    f = live.load_filings(path)
    assert [set(t) for t in f["tickers"]] == [{"AAA"}]


@pytest.mark.parametrize("name,content", [
    ("missing", None),
    ("empty", ""),
    ("header only cut off", "tickers,form,accession,acceptance_utc,items"),
    ("header only", "tickers,form,accession,acceptance_utc,items\n"),
    ("cut mid-row", FILINGS_CSV.rstrip("\n")[:-12]),                     # no trailing newline
    ("short last row", FILINGS_CSV + "EEE,8-K,a5\n"),                    # row cut after three fields
    ("wrong columns", "a,b,c\n1,2,3\n"),
    ("bad time", FILINGS_CSV.replace("2026-11-05T21:00:00Z", "not-a-time", 1)),
])
def test_an_unreadable_filing_list_raises_instead_of_returning_an_empty_one(tmp_path, name, content):
    path = tmp_path / "f.csv"
    if content is not None:
        path.write_text(content)
    with pytest.raises(Exception):
        live.load_filings(path)


def test_a_few_malformed_filing_rows_are_skipped_and_counted_but_a_mostly_broken_file_fails(tmp_path):
    header = "tickers,form,accession,acceptance_utc,items\n"
    good = "".join(f"T{i},8-K,a{i},2026-11-05T21:00:00Z,\"2.02,9.01\"\n" for i in range(40))
    bad_items = "XXX,8-K,b1,2026-11-05T21:00:00Z,\n"                  # empty items
    bad_time = "YYY,8-K,b2,garbage,\"2.02\"\n"                       # unparseable time
    path = tmp_path / "f.csv"
    path.write_text(header + good + bad_items)
    f = live.load_filings(path)
    assert len(f) == 40 and f.attrs["skipped"] == 1 and f.attrs["rows"] == 41
    assert "XXX" not in {t for ts in f["tickers"] for t in ts}
    path.write_text(header + good + bad_items + bad_time + bad_items)       # 3 of 43 rows: more than 5 %
    with pytest.raises(ValueError, match="malformed"):
        live.load_filings(path)


def test_the_guard_catches_the_loss_of_any_recorded_row_not_only_a_sharp_drop(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path))
    ids = [f"P{i}" for i in range(34)]
    sources.guard_rows("predictions", 3, ids[:3])                        # nothing recorded yet: nothing to compare
    sources.record_rows({"predictions": (34, ids), "filings": (100, ["a1", "a2"])})
    sources.guard_rows("predictions", 34, ids)
    sources.guard_rows("predictions", 40, ids + ["P34", "P35"] + [f"Q{i}" for i in range(4)])   # growth always passes
    last = ids
    for n in (31, 30, 29):                                               # 34 -> 31 -> 30 -> 29: each step 'only' a few rows
        last = last[:n]
        with pytest.raises(ValueError, match="gone"):
            sources.guard_rows("predictions", n, last)
    with pytest.raises(ValueError) as e:
        sources.guard_rows("predictions", 33, ids[1:])                   # a single recorded id missing
    assert "P0" in str(e.value) and sources.RECORD in str(e.value) and "python -m app.api.v1.paths" in str(e.value)
    assert str(tmp_path) not in str(e.value) and "/" not in str(e.value).replace("/s", "")       # names the file, not a path
    sources.guard_rows("filings", 95, ["a1", "a2"])                      # a small count change with the ids present passes
    with pytest.raises(ValueError, match="down from 100"):
        sources.guard_rows("filings", 60, ["a1", "a2"])                  # the 90 % count rule still applies
    (tmp_path / next(tmp_path.iterdir()).name / sources.RECORD).write_text("{broken")
    sources.guard_rows("predictions", 1, ["x"])                          # unreadable record: no check, no crash


def test_a_bare_count_record_is_migrated_but_a_real_drop_still_fails(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path))
    folder = paths.cache_dir()
    folder.mkdir(parents=True)
    ids = [f"P{i}" for i in range(34)]
    (folder / sources.RECORD).write_text('{"filings": 100, "predictions": 38}')    # the oldest format: a count of raw rows
    sources.guard_rows("filings", 95, [])                                 # a small change passes
    sources.guard_rows("predictions", 34, ids, rows=38)                   # 38 raw rows, 34 unique: the same 38 as recorded
    with pytest.raises(ValueError, match="down from 38"):
        sources.guard_rows("predictions", 34, ids, rows=34)               # fewer rows than 90 % of the count: a loss
    with pytest.raises(ValueError, match="down from 100"):
        sources.guard_rows("filings", 50, [])                             # the migrating build is guarded too
    with pytest.raises(ValueError, match="down from 34"):                 # 10 ids against a bare 34
        sources.guard_rows("predictions", 10, ids[:10], {"version": 2, "predictions": 34})
    sources.guard_rows("predictions", 33, ids[1:], {"predictions": 34})          # 33 is within 90 % of 34: passes
    for bad in (-1, -34):
        with pytest.raises(ValueError, match="unusable count"):
            sources.guard_rows("predictions", 34, ids, {"predictions": bad})       # a negative count is unusable
    sources.record_rows({"predictions": (34, ids)})                       # the next good build migrates it
    rec = json.loads((folder / sources.RECORD).read_text())
    assert rec["version"] == sources.RECORD_VERSION and rec["predictions"]["n"] == 34 and rec["filings"] == 100
    with pytest.raises(ValueError, match="down from 34"):
        sources.guard_rows("predictions", 20, ids)                        # migrated: the unique-id rule applies
    sources.record_rows({"filings": (95, ["a"])})
    with pytest.raises(ValueError, match="down from 95"):
        sources.guard_rows("filings", 50, ["a"])


@web
def test_a_live_build_migrates_a_bare_count_record_of_raw_rows_and_refuses_one_that_dropped(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    folder = paths.cache_dir()
    folder.mkdir(parents=True)
    raw = pd.read_csv(live.PREDICTIONS, usecols=["prediction_id"])
    (folder / sources.RECORD).write_text(json.dumps({"predictions": len(raw), "filings": len(pd.read_csv(live.SEC_FILINGS))}))
    live.build_live(NOW)                                                  # a bare count of raw rows: migrated, not failed
    rec = json.loads((folder / sources.RECORD).read_text())
    assert rec["version"] == sources.RECORD_VERSION
    assert rec["predictions"]["n"] == raw["prediction_id"].nunique() == len(rec["predictions"]["ids"])
    assert isinstance(rec["filings"], dict) and rec["filings"]["ids"]
    (folder / sources.RECORD).write_text(json.dumps({"predictions": len(raw) * 3}))            # three times the rows there now
    with pytest.raises(ValueError, match="down from"):
        live.build_live(NOW)


def test_two_checkouts_never_share_a_cache_folder_so_neither_trips_the_others_guard(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path))
    a, b = tmp_path / "work" / "repo", tmp_path / "mirror" / "repo"            # same name, different roots
    a.mkdir(parents=True)
    b.mkdir(parents=True)
    assert paths.cache_dir(a) != paths.cache_dir(b) and paths.cache_dir(a) == paths.cache_dir(a)
    assert paths.cache_dir(a).parent == paths.cache_dir(b).parent == tmp_path and ROOT not in paths.cache_dir(a).parents
    monkeypatch.setattr(paths, "ROOT", a)
    sources.record_rows({"predictions": (34, [f"P{i}" for i in range(34)])})      # checkout A has 34 rows
    with pytest.raises(ValueError):
        sources.guard_rows("predictions", 20, [f"P{i}" for i in range(20)])
    monkeypatch.setattr(paths, "ROOT", b)                                          # checkout B has fewer rows: its own record
    sources.guard_rows("predictions", 20, [f"P{i}" for i in range(20)])


def test_a_failed_run_in_one_checkout_never_uploads_another_checkouts_last_good_copy(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    a, b = tmp_path / "a" / "repo", tmp_path / "b" / "repo"
    a.mkdir(parents=True)
    b.mkdir(parents=True)
    monkeypatch.setattr(paths, "ROOT", a)
    fake_v1(monkeypatch, {"meta.json": "{\"checkout\":\"a\"}"})
    publish.write_v1(tmp_path / "out_a", NOW)                                      # a good run from checkout A
    monkeypatch.setattr(paths, "ROOT", b)                                          # the deploy mirror (B) fails
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: (_ for _ in ()).throw(RuntimeError("boom")))
    out = tmp_path / "out_b"
    assert publish.write_v1(out, NOW) is False
    assert not (out / "v1" / "meta.json").exists()                                 # nothing of A's data is carried over
    status = json.loads((out / "v1" / publish.STATUS).read_text())
    assert status["ok"] is False and status["stale"] is False and status["last_good_at_utc"] is None


@web
def test_a_truncated_filing_list_makes_the_whole_live_build_fail_so_the_last_good_one_is_served(tmp_path, monkeypatch):
    # Without this, Cisco would silently fall back to the calendar's 2026-11-12 (1.2 %).
    bad = tmp_path / "item202_filings.csv"
    bad.write_text(FILINGS_CSV.rstrip("\n")[:-12])
    monkeypatch.setattr(live, "SEC_FILINGS", bad)
    with pytest.raises(Exception):
        live.build_live(NOW)
    good = [{"cisco": "2026-11-13"}]
    state = {"fail": False}

    def build():
        if state["fail"]:
            live.build_live(NOW)
        return good

    c = cache.Cached(build, ttl=0.0)
    assert c.get() == good
    state["fail"] = True
    assert c.get() == good                                              # served at once; the rebuild behind it fails
    c.wait_idle(10)
    assert c.get() == good                                              # the failed rebuild keeps the last good payload
    c.wait_idle(10)


@web
def test_duplicate_prediction_rows_do_not_make_the_guard_think_rows_were_lost(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    real = live.PREDICTIONS.read_text().splitlines(keepends=True)
    padded = tmp_path / "predictions.csv"
    padded.write_text("".join(real + real[1:5]))                         # every id once, four rows twice
    monkeypatch.setattr(live, "PREDICTIONS", padded)
    first = live.build_live(NOW)
    padded.write_text("".join(real))                                     # the same ids, each in one row: nothing is lost
    second = live.build_live(NOW)
    assert [r.ticker for r in first.reports] == [r.ticker for r in second.reports] and len(second.reports) == _locked_counts()[1]


@web
def test_in_steady_state_a_damaged_recent_filing_row_is_skipped_with_a_warning_not_a_frozen_payload(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    good = live.build_live(NOW)                                          # records the last good build
    csco = next(r for r in good.reports if r.ticker == "CSCO")
    assert csco.confirmed and csco.reaction_day == date(2026, 11, 13)
    f = pd.read_csv(live.SEC_FILINGS, dtype=str)
    row = f["tickers"].fillna("").str.contains("CSCO") & f["acceptance_utc"].eq("2026-11-12T21:06:24Z")
    assert row.sum() == 1
    damaged = tmp_path / "item202_filings.csv"
    f.loc[row, "acceptance_utc"] = None                                  # the acceptance time of CSCO's filing is blank
    f.to_csv(damaged, index=False)
    monkeypatch.setattr(live, "SEC_FILINGS", damaged)
    lv = live.build_live(NOW)                                            # builds: the row keeps its accession number
    c = next(r for r in lv.reports if r.ticker == "CSCO")
    assert c.confirmed is False and c.basis_note == live.SKIPPED_ROW and c.reaction_day == date(2026, 11, 12)
    [warning] = skipped_row_warnings(lv)
    assert "CSCO" in warning and "1 of" in warning
    assert next(r for r in lv.reports if r.ticker == "AMAT").confirmed                  # other reports are untouched
    # the same row losing its accession number too is a lost id: that is the hard failure, with the repair hint
    f.loc[row, "accession"] = None
    f.to_csv(damaged, index=False)
    with pytest.raises(ValueError, match="gone") as e:
        live.build_live(NOW)
    assert "Repair the input file first" in str(e.value)


def damaged_filings_copy(tmp_path, accessions, column):
    f = pd.read_csv(live.SEC_FILINGS, dtype=str)
    f.loc[f["accession"].isin(accessions), column] = None
    out = tmp_path / f"filings_{column}_{len(accessions)}.csv"
    f.to_csv(out, index=False)
    return out


@web
@pytest.mark.parametrize("column", ["acceptance_utc", "tickers"])
def test_a_wave_of_damaged_recent_filings_fails_the_build_but_a_few_are_skipped(tmp_path, monkeypatch, column):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    live.build_live(NOW)                                                 # records the last good build
    recent = sorted(sources.recorded_ids("filings"))
    assert len(recent) > 60                                              # the 89 filings of the 60-day window
    cap = max(live.DAMAGED_MIN, live.DAMAGED_SHARE * len(recent))
    monkeypatch.setattr(live, "SEC_FILINGS", damaged_filings_copy(tmp_path, recent[: int(cap)], column))
    ok = live.build_live(NOW)                                            # up to the cap: skipped with a named warning
    [warning] = skipped_row_warnings(ok)
    assert f"{int(cap)} of" in warning
    monkeypatch.setattr(live, "SEC_FILINGS", damaged_filings_copy(tmp_path, recent[: int(cap) + 1], column))
    with pytest.raises(ValueError, match="damaged") as e:                # one more than the cap
        live.build_live(NOW)
    assert "Repair the input file first" in str(e.value)
    monkeypatch.setattr(live, "SEC_FILINGS", damaged_filings_copy(tmp_path, recent, column))
    with pytest.raises(ValueError, match="damaged"):                     # all of them: every report would fall back
        live.build_live(NOW)


def rewrite_record(edit):
    path = paths.cache_dir() / sources.RECORD
    rec = json.loads(path.read_text())
    edit(rec)
    path.write_text(json.dumps(rec))
    return rec


@web
def test_a_filing_row_that_stays_damaged_ages_out_of_the_cap_and_the_record(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    live.build_live(NOW)                                                 # records the last good build, with the day each id was accepted
    rec = json.loads((paths.cache_dir() / sources.RECORD).read_text())["filings"]
    assert set(rec["dates"]) == set(rec["ids"]) and all(len(d) == 10 for d in rec["dates"].values())
    recent = sorted(rec["ids"])
    cap = max(live.DAMAGED_MIN, live.DAMAGED_SHARE * len(recent))
    wave = recent[: int(cap) + 4]                                        # more rows than the cap tolerates
    monkeypatch.setattr(live, "SEC_FILINGS", damaged_filings_copy(tmp_path, wave, "acceptance_utc"))
    with pytest.raises(ValueError, match="damaged"):
        live.build_live(NOW)
    # the same rows, but the first four were accepted long before the window (as recorded): they no longer count
    old = {i: "2026-01-02" for i in wave[:4]}
    rewrite_record(lambda r: r["filings"]["dates"].update(old))
    ok = live.build_live(NOW)
    [warning] = skipped_row_warnings(ok)
    assert f"{len(wave)} of" in warning                                  # still reported as skipped rows
    after = json.loads((paths.cache_dir() / sources.RECORD).read_text())["filings"]
    assert not set(old) & set(after["ids"]) and set(wave[4:]) <= set(after["ids"])      # aged out of the record, the rest carried
    assert set(after["dates"]) == set(after["ids"])
    live.build_live(NOW)                                                 # and it stays cleared on the next build
    monkeypatch.setattr(live, "SEC_FILINGS", damaged_filings_copy(tmp_path, recent[: int(cap)], "tickers"))   # a new wave is judged on its own
    live.build_live(NOW)


REAL_FILINGS = live.SEC_FILINGS      # the committed list, whatever a test has patched `live.SEC_FILINGS` to


def filings_with(path, damaged=(), future=(), when="2030-01-01T00:00:00Z"):
    """A copy of the real filing list with `damaged` rows' acceptance time blanked and `future` rows' set to `when`."""
    f = pd.read_csv(REAL_FILINGS, dtype=str)
    f.loc[f["accession"].isin(damaged), "acceptance_utc"] = None
    f.loc[f["accession"].isin(future), "acceptance_utc"] = when
    f.to_csv(path, index=False)
    return path


def record_text():
    return (paths.cache_dir() / sources.RECORD).read_text()


@web
@pytest.mark.parametrize("when", ["2030-01-01T00:00:00Z", "2206-01-01T00:00:00Z", "2026-11-14T15:00:01Z"])
def test_one_future_dated_filing_cannot_switch_the_damage_cap_off(tmp_path, monkeypatch, when):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    live.build_live(NOW)
    before = record_text()
    recent = sorted(sources.recorded_ids("filings"))
    ancient = next(a for a in pd.read_csv(REAL_FILINGS, dtype=str)["accession"] if a not in recent)
    cap = max(live.DAMAGED_MIN, live.DAMAGED_SHARE * len(recent))
    assert 20 > cap
    monkeypatch.setattr(live, "SEC_FILINGS", filings_with(tmp_path / "a.csv", recent[:20], [ancient], when))
    with pytest.raises(ValueError, match="damaged") as e:                # 20 damaged rows and one dated after the build
        live.build_live(NOW)
    assert "Repair the input file first" in str(e.value)
    assert record_text() == before                                       # a failed build never rewrites the record
    monkeypatch.setattr(live, "SEC_FILINGS", filings_with(tmp_path / "b.csv", [], [ancient], when))
    live.build_live(NOW)                                                 # the future row alone is no wave of damage
    assert len(json.loads(record_text())["filings"]["ids"]) == len(recent)
    monkeypatch.setattr(live, "SEC_FILINGS", filings_with(tmp_path / "c.csv", recent[:3], [], when))
    live.build_live(NOW)                                                 # and a few damaged rows are still skipped
    monkeypatch.setattr(live, "SEC_FILINGS", REAL_FILINGS)
    live.build_live(NOW)                                                 # a normal file passes


@web
def test_a_recorded_filing_that_turns_up_dated_in_the_future_counts_as_damaged(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    live.build_live(NOW)
    recent = sorted(sources.recorded_ids("filings"))
    cap = max(live.DAMAGED_MIN, live.DAMAGED_SHARE * len(recent))
    monkeypatch.setattr(live, "SEC_FILINGS", filings_with(tmp_path / "a.csv", [], recent[: int(cap)]))
    live.build_live(NOW)                                                 # up to the cap: tolerated, as damaged rows are
    before = record_text()
    monkeypatch.setattr(live, "SEC_FILINGS", filings_with(tmp_path / "b.csv", [], recent[: int(cap) + 1]))
    with pytest.raises(ValueError, match="damaged"):                     # one more than the cap: dated after the build counts
        live.build_live(NOW)
    assert record_text() == before


def test_the_filing_window_ends_at_the_build_time_not_at_the_newest_date_in_the_file():
    now = datetime(2026, 11, 14, 15, 0, tzinfo=timezone.utc)
    acc = ["old", "new", "future"]
    when = ["2026-08-01T12:00:00Z", "2026-11-12T12:00:00Z", "2030-01-01T00:00:00Z"]
    f = pd.DataFrame({"accession": acc, "acceptance_utc": when, "accepted": pd.to_datetime(when, utc=True),
                      "tickers": [frozenset({"A"})] * 3})
    f.attrs["accessions"] = set(acc)
    record = {"version": sources.RECORD_VERSION, "filings": {"n": 3, "ids": acc,
              "dates": {"old": "2026-08-01", "new": "2026-11-12", "future": "2026-11-13"}}}
    w = live.recent_filings(f, record, now)
    assert w.damaged == {"future"}                                       # dated after the build: damaged
    assert set(w.record_ids) == {"new", "future"}                        # "old" is older than 60 days before the build
    assert w.known == {"new", "future"}
    far = f.copy()
    far.loc[far["accession"].eq("future"), "accepted"] = pd.Timestamp("2206-01-01", tz="UTC")
    assert live.recent_filings(far, record, now).damaged == {"future"}   # however far ahead


@web
def test_a_recorded_filing_without_a_date_counts_and_is_stamped_with_the_build_day(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    live.build_live(NOW)
    rewrite_record(lambda r: r["filings"].pop("dates"))            # an older record: ids without dates
    recent = sorted(json.loads((paths.cache_dir() / sources.RECORD).read_text())["filings"]["ids"])
    monkeypatch.setattr(live, "SEC_FILINGS", damaged_filings_copy(tmp_path, recent[:3], "acceptance_utc"))
    live.build_live(NOW)
    after = json.loads((paths.cache_dir() / sources.RECORD).read_text())["filings"]
    assert all(after["dates"][i] == "2026-11-14" for i in recent[:3])   # unknown age: counted, and aging starts today
    rewrite_record(lambda r: r["filings"].update(dates={**r["filings"]["dates"], recent[0]: "not a date"}))
    live.build_live(NOW)                                                 # an unusable date is an unknown one, not an error
    wave = recent[: int(max(live.DAMAGED_MIN, live.DAMAGED_SHARE * len(recent))) + 1]
    monkeypatch.setattr(live, "SEC_FILINGS", damaged_filings_copy(tmp_path, wave, "tickers"))
    with pytest.raises(ValueError, match="damaged"):                     # undated rows still count toward the cap
        rewrite_record(lambda r: r["filings"].pop("dates"))
        live.build_live(NOW)


@web
def test_a_damaged_record_cannot_hide_a_real_loss_from_the_live_build(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    live.build_live(NOW)
    path = paths.cache_dir() / sources.RECORD
    rec = json.loads(path.read_text())
    rec["filings"]["n"] = "abc"                                          # the count is unusable ...
    path.write_text(json.dumps(rec))
    lines = live.SEC_FILINGS.read_text().splitlines(keepends=True)
    half = tmp_path / "half.csv"
    half.write_text("".join(lines[:1] + lines[len(lines) // 2:]))        # ... and the filing list loses its first half
    monkeypatch.setattr(live, "SEC_FILINGS", half)
    with pytest.raises(ValueError, match="gone"):
        live.build_live(NOW)                                             # the ids are checked first: not a pass, not baked in
    assert json.loads(path.read_text())["filings"]["n"] == "abc"          # and nothing was recorded
    monkeypatch.undo()
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    with pytest.raises(ValueError, match="unusable count"):              # with the full file the bad count itself is reported
        live.build_live(NOW)


@web
def test_an_unusable_record_is_logged_once_per_live_build(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    folder = paths.cache_dir()
    folder.mkdir(parents=True)
    (folder / sources.RECORD).write_text("{broken")
    with caplog.at_level("WARNING"):
        payload = live.build_live(NOW)
    assert caplog.text.count("guard is off") == 1 and len(payload.reports) == _locked_counts()[1]
    assert json.loads((folder / sources.RECORD).read_text())["version"] == sources.RECORD_VERSION     # rewritten


@web
def test_the_live_build_for_publish_does_not_write_the_record_until_asked(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    calls = []
    monkeypatch.setattr(sources, "record_rows", lambda rec: calls.append(rec))
    payload, record = live.build_live_pending(NOW)
    live.build_live(NOW, record=False)
    assert calls == [] and set(record) == {"predictions", "filings"} and record["predictions"][0] == _locked_counts()[0]
    live.build_live(NOW)
    assert len(calls) == 1 and calls[0]["predictions"] == record["predictions"]
    files = publish.build_v1(NOW)
    assert len(calls) == 1 and files.record["predictions"] == record["predictions"]     # build_v1 recorded nothing either
    assert isinstance(files, publish.V1Files)


@web
def test_a_truncated_or_missing_predictions_file_makes_the_live_build_fail(tmp_path, monkeypatch):
    path = tmp_path / "predictions.csv"
    path.write_text("prediction_id,created_at_utc,model,ticker\nA_B0,2026-11-04T18:04:34Z,B0,AAA")     # cut off
    monkeypatch.setattr(live, "PREDICTIONS", path)
    with pytest.raises(Exception):
        live.build_live(NOW)
    path.write_text("prediction_id,created_at_utc,model,ticker,report_date,expected_session,session_source,"
                    "expected_reaction_day,asof_close_date,predicted_abs_move,predicted_big_move,"
                    "sigma20_asof,implied_move_at_prediction,notes\n")                  # header only: not a valid list
    with pytest.raises(ValueError, match="data rows"):
        live.build_live(NOW)
    path.write_text("prediction_id,created_at_utc,model,ticker,report_date,expected_session,session_source,"
                    "expected_reaction_day,asof_close_date,predicted_abs_move,predicted_big_move,"
                    "implied_move_at_prediction,notes\n")                  # no sigma20_asof column: sigma20 would be silently null
    with pytest.raises(ValueError, match="sigma20_asof"):
        live.build_live(NOW)
    path.unlink()
    with pytest.raises(FileNotFoundError):
        live.build_live(NOW)


HEADER = "tickers,form,accession,acceptance_utc,items\n"


def filing_row(ticker, accepted="2026-11-12T21:06:24Z", items='"2.02,9.01"', acc="a"):
    return f"{ticker},8-K,{acc},{accepted},{items}\n"


def filler_rows(n=60):
    return "".join(filing_row(f"T{i}", acc=f"t{i}") for i in range(n))


def test_a_skipped_filing_row_names_its_company_and_changes_that_reports_note(tmp_path, cal):
    # CSCO's filing has a blank acceptance time: the row is skipped, so the report would fall back to the calendar
    # day. It must not say "no qualifying 8-K is on file yet": a row that may be this company's could not be read.
    path = tmp_path / "f.csv"
    path.write_text(HEADER + filler_rows() + filing_row("CSCO", accepted="", acc="c1"))
    f = live.load_filings(path)
    assert f.attrs["skipped"] == 1 and f.attrs["skipped_tickers"] == ["CSCO"] and f.attrs["unattributed"] == 0
    pred = pred_frame(dict(prediction_id="c_b0", ticker="CSCO"), dict(prediction_id="o_b0", ticker="OTHR"))
    rows = {r["ticker"]: r for r in live.build_reports(pred, cal, StubCloses({}), f, {}, None, ["B0"], filers={"CSCO", "OTHR"})}
    assert rows["CSCO"]["confirmed"] is False and rows["CSCO"]["basis_note"] == live.SKIPPED_ROW
    assert rows["OTHR"]["basis_note"] == live.NOT_ON_FILE               # an unaffected company keeps the plain note
    assert "on file yet" not in live.SKIPPED_ROW and "could not be read" in live.SKIPPED_ROW


def test_a_skipped_row_whose_company_is_unreadable_affects_every_calendar_report(tmp_path, cal):
    path = tmp_path / "f.csv"
    path.write_text(HEADER + filler_rows() + filing_row("", acc="x1"))      # no company at all
    f = live.load_filings(path)
    assert f.attrs["skipped"] == 1 and f.attrs["skipped_tickers"] == [] and f.attrs["unattributed"] == 1
    pred = pred_frame(dict(prediction_id="c_b0", ticker="ANY"))
    [r] = live.build_reports(pred, cal, StubCloses({}), f, {}, None, ["B0"], filers={"ANY"})
    assert r["basis_note"] == live.SKIPPED_ROW


def test_a_readable_filing_before_the_lock_outranks_a_skipped_row_note(tmp_path, cal):
    path = tmp_path / "f.csv"
    path.write_text(HEADER + filler_rows() + filing_row("AAA", accepted="2026-11-10T17:00:00Z", acc="e1") + filing_row("BBB", accepted=""))
    f = live.load_filings(path)
    pred = pred_frame(dict(prediction_id="a_b0", ticker="AAA"))
    [r] = live.build_reports(pred, cal, StubCloses({}), f, {}, None, ["B0"], filers={"AAA"})
    assert r["basis_note"] == live.BEFORE_LOCK


def test_a_documented_6k_filer_is_only_called_unconfirmable_while_it_has_no_item_202_data(cal):
    pred = pred_frame(dict(prediction_id="arm_b0", ticker="ARM"))
    no_data = {r["ticker"]: r for r in live.build_reports(pred, cal, StubCloses({}), filings(), {}, None, ["B0"], filers={"AAA"})}
    assert no_data["ARM"]["basis_note"] == live.FOREIGN_FILER
    # ARM on the list but present in the Item 2.02 data (or in events): it files 8-Ks, so no such claim
    with_data = {r["ticker"]: r for r in live.build_reports(pred, cal, StubCloses({}), filings(), {}, None, ["B0"], filers={"AAA", "ARM"})}
    assert with_data["ARM"]["basis_note"] == live.NOT_ON_FILE
    unknown = {r["ticker"]: r for r in live.build_reports(pred, cal, StubCloses({}), filings(), {}, None, ["B0"], filers=None)}
    assert unknown["ARM"]["basis_note"] == live.NOT_ON_FILE                 # filers unknown: no claim either


def pred_frame(*rows) -> pd.DataFrame:
    cols = ["prediction_id", "created_at_utc", "model", "ticker", "report_date", "expected_session",
            "session_source", "expected_reaction_day", "asof_close_date", "predicted_abs_move",
            "predicted_big_move", "sigma20_asof", "implied_move_at_prediction", "notes"]
    base = dict(created_at_utc="2026-11-10T18:00:00Z", model="B0", ticker="AAA", report_date="2026-11-11",
                expected_session="after_close", session_source="av_calendar", expected_reaction_day="2026-11-12",
                asof_close_date="2026-11-10", predicted_abs_move=0.04, predicted_big_move=0, sigma20_asof=0.03,
                implied_move_at_prediction=0.05, notes=None)
    return pd.DataFrame([{**base, **r} for r in rows], columns=cols)


class StubCloses:
    def __init__(self, series):
        self.series = series

    def get(self, ticker):
        return self.series.get(ticker)


def series(values: dict[str, float]) -> pd.Series:
    return pd.Series(list(values.values()), index=pd.to_datetime(list(values)), dtype=float)


def test_build_reports_measures_the_move_on_the_filed_day(cal):
    # Expected 11-12 (after the close on 11-11) but filed 11-12 after the close: reaction day 11-13.
    closes = StubCloses({"AAA": series({"2026-11-11": 100.0, "2026-11-12": 101.0, "2026-11-13": 94.0})})
    pred = pred_frame(dict(prediction_id="a_b0"), dict(prediction_id="a_v0", model="v0", predicted_abs_move=0.07))
    f = filings(("AAA", "2026-11-12T21:06:00Z"))
    [r] = live.build_reports(pred, cal, closes, f, {"AAA": "Alpha Inc."}, date(2026, 11, 13), ["B0", "v0"])
    assert r["reaction_day_expected"] == "2026-11-12" and r["reaction_day_filed"] == "2026-11-13"
    assert r["reaction_day"] == "2026-11-13" and r["realized_basis"] == "filing"
    assert r["realized"] == pytest.approx(abs(94.0 / 101.0 - 1))        # not the 1% of the expected day
    assert r["status"] == "scored" and r["company"] == "Alpha Inc."
    assert r["predictions"] == {"B0": 0.04, "v0": 0.07}
    assert r["filing_accepted_utc"] == "2026-11-12T21:06:00Z"
    assert r["confirmed"] is True and r["basis_note"] is None


def test_build_reports_without_a_filing_uses_the_calendar_day_and_pending_status(cal):
    closes = StubCloses({"AAA": series({"2026-11-11": 100.0, "2026-11-12": 90.0})})
    pred = pred_frame(dict(prediction_id="a_b0"))
    [r] = live.build_reports(pred, cal, closes, filings(), {}, date(2026, 11, 12), ["B0", "v0"])
    assert r["realized_basis"] == "calendar" and r["reaction_day_filed"] is None and r["filing_accepted_utc"] is None
    assert r["realized"] == pytest.approx(0.10) and r["status"] == "scored"
    assert r["predictions"] == {"B0": 0.04, "v0": None}                  # v0 did not predict this report
    [late] = live.build_reports(pred, cal, StubCloses({}), filings(), {}, date(2026, 11, 12), ["B0"])
    assert late["realized"] is None and late["status"] == "bar missing"  # the market closed that day
    [future] = live.build_reports(pred, cal, StubCloses({}), filings(), {}, date(2026, 11, 11), ["B0"])
    assert future["status"] == "pending"


def test_a_report_on_the_calendar_day_says_why_it_is_not_confirmed(cal):
    pred = pred_frame(*(dict(prediction_id=f"{t}_b0", ticker=t) for t in ("AAA", "NOF", "ARM", "EARLY")))
    early = filings(("EARLY", "2026-11-10T17:00:00Z"))                       # accepted before the 18:00 lock, in the window
    rows = {r["ticker"]: r for r in live.build_reports(pred, cal, StubCloses({}), early, {}, None, ["B0"],
                                                       filers={"AAA", "EARLY"})}
    assert all(r["confirmed"] is False for r in rows.values())
    assert rows["AAA"]["basis_note"] == live.NOT_ON_FILE
    assert rows["NOF"]["basis_note"] == live.NO_8K_HISTORY
    assert rows["ARM"]["basis_note"] == live.FOREIGN_FILER
    assert rows["EARLY"]["basis_note"] == live.BEFORE_LOCK
    notes = [live.NOT_ON_FILE, live.NO_8K_HISTORY, live.FOREIGN_FILER, live.BEFORE_LOCK]
    assert len(set(notes)) == 4                                              # four situations, four notes
    assert "on file yet" in live.NOT_ON_FILE and "6-K" in live.FOREIGN_FILER and "already on file" in live.BEFORE_LOCK
    assert "never" not in live.NO_8K_HISTORY.lower() and "will confirm" not in live.NO_8K_HISTORY   # claims no more than known


def test_duplicate_prediction_ids_resolve_to_the_earliest_one(cal):
    closes = StubCloses({"AAA": series({"2026-11-11": 100.0, "2026-11-12": 110.0})})
    pred = pred_frame(
        dict(prediction_id="p1", created_at_utc="2026-11-11T09:00:00Z", predicted_abs_move=0.09, implied_move_at_prediction=0.20),
        dict(prediction_id="p1", created_at_utc="2026-11-10T09:00:00Z", predicted_abs_move=0.01, implied_move_at_prediction=0.03),
        dict(prediction_id="p1", created_at_utc="2026-11-10T15:00:00Z", predicted_abs_move=0.05, implied_move_at_prediction=0.04))
    for frame in (data.dedupe_predictions(pred), pred):                   # deduped, and the raw file order too
        [r] = live.build_reports(frame, cal, closes, filings(), {}, date(2026, 11, 12), ["B0"])
        assert r["predictions"]["B0"] == 0.01 and r["implied"] == 0.03
        assert r["locked_at_utc"] == "2026-11-10T09:00:00Z"


@pytest.mark.parametrize("bad_day", ["2026-11-12", "2026-11-11"])         # the reaction-day bar, or the pre-report bar
def test_a_nan_price_bar_is_a_missing_bar_never_a_scored_report(cal, bad_day):
    values = {"2026-11-11": 100.0, "2026-11-12": 90.0}
    values[bad_day] = float("nan")
    closes = StubCloses({"AAA": series(values)})
    pred = pred_frame(dict(prediction_id="a_b0"))
    [r] = live.build_reports(pred, cal, closes, filings(), {}, date(2026, 11, 12), ["B0"])
    assert r["realized"] is None and r["status"] == "bar missing"
    board = live.scoreboard([r], ["B0"])
    assert board["common"]["n"] == 0 and board["own"]["B0"]["n"] == 0
    assert live.running_error([r], ["B0"]) == []
    v0 = data.realized_move("AAA", "2026-11-12", cal, closes)             # V0 itself is unchanged: it still gives NaN
    assert v0 != v0


def test_finite_move_rejects_zero_and_missing_bars(cal):
    closes = StubCloses({"A": series({"2026-11-11": 0.0, "2026-11-12": 5.0}),
                         "B": series({"2026-11-11": 100.0, "2026-11-12": 105.0})})
    assert live.finite_move("A", "2026-11-12", cal, closes) is None
    assert live.finite_move("B", "2026-11-12", cal, closes) == pytest.approx(0.05)
    assert live.finite_move("C", "2026-11-12", cal, closes) is None


# ======================================================================== 1b. price path, sigma20, results day, future filings
PATH_DAYS = list(range(-20, 4))


def path_bars(cal, reaction_day, base=40.0, step=0.5):
    """One bar per session for days -20..+3 around `reaction_day`: close(k) = base + step * (k + 1), so day -1 = base."""
    return series({cal.offset(reaction_day, k).isoformat(): base + step * (k + 1) for k in PATH_DAYS})


def one_report(cal, bars, market, *, f=None, **row):
    pred = pred_frame(dict(prediction_id="a_b0", **row))
    [r] = live.build_reports(pred, cal, StubCloses({"AAA": bars} if bars is not None else {}),
                             f if f is not None else filings(), {}, market, ["B0"])
    return r


def test_a_report_carries_its_price_path_indexed_to_the_close_before_the_report(cal):
    # Expected 11-12 (after the close on 11-11), filed after the close on 11-12: the reaction day is Fri 11-13.
    rd = date(2026, 11, 13)
    r = one_report(cal, path_bars(cal, rd), date(2026, 11, 18), f=filings(("AAA", "2026-11-12T21:06:00Z")))
    p = r["price_path"]
    assert r["reaction_day"] == "2026-11-13"
    assert [x["day"] for x in p] == PATH_DAYS and len(p) == 24
    assert [x["date"] for x in p] == [cal.offset(rd, k).isoformat() for k in PATH_DAYS]
    assert p[0]["date"] == "2026-10-16" and p[PATH_DAYS.index(-1)]["date"] == "2026-11-12"      # the pre-close day
    by_day = {x["day"]: x["close"] for x in p}
    assert by_day[-1] == 100.0
    assert by_day[0] == pytest.approx(100 * 40.5 / 40.0, abs=1e-4) and by_day[-20] == pytest.approx(100 * 30.5 / 40.0, abs=1e-4)
    assert by_day[3] == pytest.approx(100 * 42.0 / 40.0, abs=1e-4)
    assert all(x["close"] is not None for x in p)


def test_the_price_path_is_centred_on_the_filed_day_not_the_expected_one(cal):
    expected, filed = date(2026, 11, 12), date(2026, 11, 13)
    bars = path_bars(cal, filed)
    r = one_report(cal, bars, date(2026, 11, 18), f=filings(("AAA", "2026-11-12T21:06:00Z")))
    assert {x["day"]: x["date"] for x in r["price_path"]}[0] == filed.isoformat()
    r = one_report(cal, path_bars(cal, expected), date(2026, 11, 18))                          # no filing: the calendar day
    assert {x["day"]: x["date"] for x in r["price_path"]}[0] == expected.isoformat()


def test_a_missing_or_priceless_bar_is_null_in_the_path_and_every_other_point_stays(cal):
    rd = date(2026, 11, 12)
    bars = path_bars(cal, rd)
    bars = bars.drop(pd.Timestamp(cal.offset(rd, -7)))                                         # a missing bar
    bars[pd.Timestamp(cal.offset(rd, 2))] = float("nan")                                       # a bar without a price
    r = one_report(cal, bars, date(2026, 11, 18))
    by_day = {x["day"]: x["close"] for x in r["price_path"]}
    assert len(r["price_path"]) == 24
    assert by_day[-7] is None and by_day[2] is None
    assert sum(v is None for v in by_day.values()) == 2 and by_day[-1] == 100.0


def test_the_whole_price_path_is_null_without_the_close_before_the_report(cal):
    rd = date(2026, 11, 12)
    no_base = path_bars(cal, rd).drop(pd.Timestamp(cal.offset(rd, -1)))
    assert one_report(cal, no_base, date(2026, 11, 18))["price_path"] is None
    nan_base = path_bars(cal, rd)
    nan_base[pd.Timestamp(cal.offset(rd, -1))] = float("nan")
    assert one_report(cal, nan_base, date(2026, 11, 18))["price_path"] is None
    zero_base = path_bars(cal, rd)
    zero_base[pd.Timestamp(cal.offset(rd, -1))] = 0.0
    assert one_report(cal, zero_base, date(2026, 11, 18))["price_path"] is None
    assert one_report(cal, None, date(2026, 11, 18))["price_path"] is None                    # no price file at all
    r = one_report(cal, no_base, date(2026, 11, 18))
    assert r["status"] == "bar missing" and r["realized"] is None                              # the rest of the report is as before


def test_the_price_path_of_a_report_not_yet_scored_stops_at_the_last_bar_on_file(cal):
    rd = date(2026, 11, 13)
    bars = path_bars(cal, rd)
    bars = bars[bars.index <= pd.Timestamp("2026-11-12")]                                      # last bar: the pre-close day
    r = one_report(cal, bars, date(2026, 11, 12), expected_reaction_day="2026-11-13")
    assert r["status"] == "pending"
    p = r["price_path"]
    assert p[-1] == {"day": -1, "date": "2026-11-12", "close": 100.0} and len(p) == 20          # days -20..-1; nothing after
    # the same report once its day has come, but the market is still one bar ahead of this ticker's file: a gap, not a stop
    r = one_report(cal, bars, date(2026, 11, 13), expected_reaction_day="2026-11-13")
    assert r["status"] == "bar missing" and r["price_path"][-1] == {"day": 0, "date": "2026-11-13", "close": None}
    assert len(r["price_path"]) == 21
    # no market date at all: the ticker's own last bar is the end
    r = one_report(cal, bars, None, expected_reaction_day="2026-11-13")
    assert r["price_path"][-1]["day"] == -1


def test_a_price_path_whose_day_before_the_report_has_not_closed_yet_is_null(cal):
    rd = date(2026, 11, 20)                       # reaction day in the future: day -1 is 11-19
    bars = path_bars(cal, rd)
    bars = bars[bars.index <= pd.Timestamp("2026-11-17")]
    r = one_report(cal, bars, date(2026, 11, 17), expected_reaction_day="2026-11-20")
    assert r["status"] == "pending" and r["price_path"] is None


def test_a_scored_report_stops_at_the_last_day_that_has_happened(cal):
    rd = date(2026, 11, 13)
    bars = path_bars(cal, rd)
    bars = bars[bars.index <= pd.Timestamp("2026-11-16")]                                      # day +1 is the newest bar
    r = one_report(cal, bars, date(2026, 11, 16), f=filings(("AAA", "2026-11-12T21:06:00Z")))
    assert r["status"] == "scored"
    assert [x["day"] for x in r["price_path"]] == list(range(-20, 2))                          # +2 and +3 have not happened


def test_sigma20_is_the_one_recorded_with_the_locked_prediction(cal):
    pred = pred_frame(
        dict(prediction_id="a_b0", created_at_utc="2026-11-10T09:00:00Z", sigma20_asof=0.021),
        dict(prediction_id="a_v0", created_at_utc="2026-11-10T20:00:00Z", model="v0", sigma20_asof=0.024))
    [r] = live.build_reports(pred, cal, StubCloses({}), filings(), {}, None, ["B0", "v0"])
    assert r["sigma20"] == 0.021 and r["locked_at_utc"] == "2026-11-10T09:00:00Z"            # the earliest row's, like asof_close_date
    for missing in (float("nan"), None):
        [r] = live.build_reports(pred_frame(dict(prediction_id="x", sigma20_asof=missing)), cal, StubCloses({}),
                                 filings(), {}, None, ["B0"])
        assert r["sigma20"] is None


def walk(cal, last_day, n=40, seed=7):
    """A price series with irregular daily returns on the `n` sessions ending at `last_day`, and those returns."""
    import numpy as np
    rets = np.random.default_rng(seed).normal(0.0, 0.02, n)
    days = [cal.offset(last_day, k) for k in range(-n + 1, 1)]
    prices = 50.0 * np.cumprod(1.0 + rets)
    return series({d.isoformat(): float(v) for d, v in zip(days, prices)}), rets


def test_sigma20_on_is_the_sample_sd_of_the_20_returns_ending_that_day(cal):
    import numpy as np
    from app.api.v1 import pricepath
    day = date(2026, 11, 12)
    s, rets = walk(cal, day)
    assert pricepath.sigma20_on(s, cal, day) == pytest.approx(np.std(rets[-20:], ddof=1), rel=1e-9)
    earlier = cal.offset(day, -3)                                                            # any session, not only the newest
    assert pricepath.sigma20_on(s, cal, earlier) == pytest.approx(np.std(rets[-23:-3], ddof=1), rel=1e-9)


def test_sigma20_on_is_null_when_a_bar_is_missing_never_a_figure_over_a_stretched_window(cal):
    from app.api.v1 import pricepath
    day = date(2026, 11, 12)
    s, _ = walk(cal, day)
    assert pricepath.sigma20_on(s, cal, day) is not None
    assert pricepath.sigma20_on(s.drop(pd.Timestamp(day)), cal, day) is None                  # no bar on the day itself
    assert pricepath.sigma20_on(s.drop(pd.Timestamp(cal.offset(day, -9))), cal, day) is None  # a gap inside the window
    assert pricepath.sigma20_on(s.drop(pd.Timestamp(cal.offset(day, -20))), cal, day) is None  # the base close of the first return
    nan = s.copy()
    nan[pd.Timestamp(cal.offset(day, -5))] = float("nan")
    assert pricepath.sigma20_on(nan, cal, day) is None
    assert pricepath.sigma20_on(s.iloc[-15:], cal, day) is None                               # fewer than 21 closes
    assert pricepath.sigma20_on(s, cal, date(2026, 11, 14)) is None                           # a Saturday
    assert pricepath.sigma20_on(None, cal, day) is None and pricepath.sigma20_on(s, cal, None) is None
    assert pricepath.sigma20_on(s.iloc[:0], cal, day) is None


def test_a_report_carries_both_sigma20s_the_one_the_models_saw_and_the_one_on_the_close_before_the_report(cal):
    import numpy as np
    reaction = date(2026, 11, 13)                         # filed after the close on 11-12: the close before the report is 11-12
    s, rets = walk(cal, date(2026, 11, 13), n=45)         # bars through the reaction day
    r = one_report(cal, s, date(2026, 11, 18), f=filings(("AAA", "2026-11-12T21:06:00Z")), sigma20_asof=0.031)
    assert r["reaction_day"] == reaction.isoformat()
    assert r["sigma20"] == 0.031                                                              # as recorded with the prediction
    assert r["sigma20_preclose"] == pytest.approx(np.std(rets[-21:-1], ddof=1), abs=5e-7)     # the 20 returns up to 11-12, rounded to 6 places
    assert r["sigma20"] != r["sigma20_preclose"]
    assert round(r["sigma20_preclose"], 6) == r["sigma20_preclose"]


def test_sigma20_preclose_is_null_without_the_bars_and_leaves_sigma20_alone(cal):
    s, _ = walk(cal, date(2026, 11, 12), n=45)
    no_pre = s.drop(pd.Timestamp("2026-11-11"))                                              # the close before an 11-12 reaction day
    for bars in (no_pre, None):
        r = one_report(cal, bars, date(2026, 11, 18), sigma20_asof=0.031, expected_reaction_day="2026-11-12")
        assert r["sigma20_preclose"] is None and r["sigma20"] == 0.031
    pending = s[s.index <= pd.Timestamp("2026-11-10")]                                       # day -1 has not closed yet
    r = one_report(cal, pending, date(2026, 11, 10), sigma20_asof=0.031, expected_reaction_day="2026-11-12")
    assert r["status"] == "pending" and r["sigma20_preclose"] is None


@pytest.mark.parametrize("accepted, report_date, day, session, reaction", [
    ("2026-11-12T21:06:24Z", "2026-11-11", "2026-11-12", "after_close", "2026-11-13"),    # Cisco: 16:06 ET, a day after the calendar
    ("2026-11-09T11:53:11Z", "2026-11-09", "2026-11-09", "pre_market", "2026-11-09"),     # 06:53 ET
    ("2026-11-12T15:00:00Z", "2026-11-12", "2026-11-12", "intraday", "2026-11-12"),       # 10:00 ET
    ("2026-11-14T15:00:00Z", "2026-11-13", "2026-11-14", "pre_market", "2026-11-16"),     # Saturday: rolls to Monday
    ("2026-11-12T01:30:00Z", "2026-11-11", "2026-11-11", "after_close", "2026-11-12"),    # UTC says the 12th; New York is the 11th, 20:30
    ("2026-11-27T18:30:00Z", "2026-11-27", "2026-11-27", "after_close", "2026-11-30"),    # 13:30 ET: after the early close
])
def test_results_day_and_session_are_the_new_york_day_and_part_of_day_of_the_filing(cal, accepted, report_date, day, session, reaction):
    pred = pred_frame(dict(prediction_id="a_b0", report_date=report_date, expected_reaction_day=reaction,
                           created_at_utc="2026-11-08T18:00:00Z"))                              # locked before every filing below
    [r] = live.build_reports(pred, cal, StubCloses({}), filings(("AAA", accepted)), {}, None, ["B0"])
    assert (r["results_day"], r["results_session"]) == (day, session)
    assert r["reaction_day_filed"] == reaction and r["filing_accepted_utc"] == accepted


def test_results_day_and_session_are_null_without_a_filing_on_file(cal):
    for f in (filings(), filings(("AAA", "2026-11-10T17:00:00Z")), filings(("OTHR", "2026-11-12T21:00:00Z"))):  # none; before the lock; other company
        r = one_report(cal, None, None, f=f)
        assert r["reaction_day_filed"] is None
        assert r["results_day"] is None and r["results_session"] is None


FUTURE_NOW = datetime(2026, 11, 14, 15, 0, tzinfo=timezone.utc)


def test_load_filings_drops_rows_accepted_after_the_build_time_and_counts_them(tmp_path):
    path = tmp_path / "f.csv"
    path.write_text(HEADER + filing_row("PAST", "2026-11-12T21:06:24Z", acc="p1")
                    + filing_row("EDGE", "2026-11-14T15:00:00Z", acc="e1")           # exactly the build time: not after it
                    + filing_row("LATE", "2026-11-14T15:00:01Z", acc="l1")
                    + filing_row("FAR", "2099-01-01T00:00:00Z", acc="f1"))
    f = live.load_filings(path, now_utc=FUTURE_NOW)
    assert sorted(t for s in f["tickers"] for t in s) == ["EDGE", "PAST"]
    assert f.attrs["future"] == 2 and f.attrs["skipped"] == 0
    assert f.attrs["rows"] == 4 and f.attrs["accessions"] == {"p1", "e1", "l1", "f1"}        # the guard still sees the whole file
    naive = live.load_filings(path, now_utc=FUTURE_NOW.replace(tzinfo=None))                  # a naive time is UTC
    assert naive.attrs["future"] == 2


def test_load_filings_without_a_build_time_uses_the_clock_so_no_caller_can_match_a_future_row(tmp_path):
    path = tmp_path / "f.csv"
    path.write_text(HEADER + filing_row("PAST", "2026-11-12T21:06:24Z", acc="p1") + filing_row("FAR", "2099-01-01T00:00:00Z", acc="f1"))
    f = live.load_filings(path)
    assert [set(s) for s in f["tickers"]] == [{"PAST"}] and f.attrs["future"] == 1


def test_a_filing_dated_after_the_build_never_confirms_a_report(tmp_path, cal):
    # Accepted Sun 2026-11-15 21:00 UTC: inside the 4-day window and after the lock, so only its date can exclude it.
    path = tmp_path / "f.csv"
    path.write_text(HEADER + filing_row("AAA", "2026-11-15T21:00:00Z", acc="x1"))
    pred = pred_frame(dict(prediction_id="a_b0"))
    build = lambda now: live.build_reports(pred, cal, StubCloses({}), live.load_filings(path, now_utc=now), {}, None, ["B0"],
                                           filers={"AAA"})[0]
    r = build(FUTURE_NOW)
    assert r["reaction_day_filed"] is None and r["confirmed"] is False and r["realized_basis"] == "calendar"
    assert r["results_day"] is None and r["basis_note"] == live.NOT_ON_FILE
    later = build(datetime(2026, 11, 16, 12, 0, tzinfo=timezone.utc))                          # the same file once that time has passed
    assert later["reaction_day_filed"] == "2026-11-16" and later["results_day"] == "2026-11-15"
    assert later["results_session"] == "pre_market"                                            # a Sunday release


# ======================================================================== 2. scoring arithmetic
def report(ticker, day, realized, implied, confirmed=True, **preds):
    return {"ticker": ticker, "report_date": "2026-11-05", "reaction_day": day, "realized": realized,
            "implied": implied, "predictions": preds, "confirmed": confirmed}


FIXTURE = [
    report("A", "2026-11-06", 0.10, 0.06, B0=0.04, v0=0.12),                  # errors: .06 .02 .04
    report("B", "2026-11-06", 0.05, 0.05, confirmed=False, B0=0.03, v0=0.09),  # errors: .02 .04 .00
    report("C", "2026-11-09", 0.20, 0.10, B0=0.10, v0=None),                  # v0 missing: excluded from common
    report("D", "2026-11-09", 0.02, None, B0=0.05, v0=0.01),                  # implied missing: excluded from common
    report("E", "2026-11-10", 0.08, 0.07, confirmed=False, B0=0.06, v0=0.10),  # errors: .02 .02 .01
    report("F", "2026-11-10", None, 0.07, B0=0.06, v0=0.10),                  # not scored yet: in neither set
]


def test_scoreboard_common_set_is_the_reports_every_predictor_has():
    s = live.scoreboard(FIXTURE, ["B0", "v0"])
    assert s["keys"] == ["B0", "v0", "implied"]
    assert s["common"]["n"] == 3 and s["common"]["n_scored"] == 5
    assert s["common"]["mae"]["B0"] == pytest.approx((0.06 + 0.02 + 0.02) / 3)
    assert s["common"]["mae"]["v0"] == pytest.approx((0.02 + 0.04 + 0.02) / 3)
    assert s["common"]["mae"]["implied"] == pytest.approx((0.04 + 0.00 + 0.01) / 3)
    assert s["common"]["excluded"] == [{"ticker": "C", "report_date": "2026-11-05", "missing": ["v0"]},
                                       {"ticker": "D", "report_date": "2026-11-05", "missing": ["implied"]}]


def test_scoreboard_own_set_is_each_predictors_scored_reports():
    own = live.scoreboard(FIXTURE, ["B0", "v0"])["own"]
    assert own["B0"]["n"] == 5 and own["B0"]["mae"] == pytest.approx((0.06 + 0.02 + 0.10 + 0.03 + 0.02) / 5)
    assert own["v0"]["n"] == 4 and own["v0"]["mae"] == pytest.approx((0.02 + 0.04 + 0.01 + 0.02) / 4)
    assert own["implied"]["n"] == 4 and own["implied"]["mae"] == pytest.approx((0.04 + 0.00 + 0.10 + 0.01) / 4)


def test_scoreboard_counts_the_reports_that_rest_on_the_calendar_day_and_keeps_them_in_the_scores():
    s = live.scoreboard(FIXTURE, ["B0", "v0"])
    assert s["common"]["n_unconfirmed"] == 2                     # B and E are in the common set
    assert {k: v["n_unconfirmed"] for k, v in s["own"].items()} == {"B0": 2, "v0": 2, "implied": 2}
    all_confirmed = live.scoreboard([{**r, "confirmed": True} for r in FIXTURE], ["B0", "v0"])
    assert all_confirmed["common"]["mae"] == s["common"]["mae"]  # the flag never changes a score


def test_scoreboard_with_nothing_scored_is_empty_not_a_crash():
    s = live.scoreboard([report("F", "2026-11-10", None, 0.07, B0=0.06)], ["B0"])
    assert s["common"]["n"] == 0 and s["common"]["mae"] == {"B0": None, "implied": None}
    assert s["own"]["B0"] == {"n": 0, "n_unconfirmed": 0, "mae": None}


def test_running_error_is_cumulative_on_the_common_set_by_reaction_day():
    pts = live.running_error(FIXTURE, ["B0", "v0"])
    assert [p["reaction_day"] for p in pts] == ["2026-11-06", "2026-11-10"]   # 11-09 has no common report
    assert [p["n"] for p in pts] == [2, 3]
    assert pts[0]["mae"]["B0"] == pytest.approx((0.06 + 0.02) / 2)
    assert pts[0]["mae"]["v0"] == pytest.approx((0.02 + 0.04) / 2)
    assert pts[0]["mae"]["implied"] == pytest.approx((0.04 + 0.00) / 2)
    assert pts[1]["mae"]["B0"] == pytest.approx((0.06 + 0.02 + 0.02) / 3)
    last = live.scoreboard(FIXTURE, ["B0", "v0"])["common"]["mae"]
    assert pts[-1]["mae"] == pytest.approx(last)                              # the curve ends at the scoreboard


def test_running_error_uses_the_filed_reaction_day():
    rows = [{**report("A", "2026-11-13", 0.1, 0.1, B0=0.1), "reaction_day_expected": "2026-11-12"}]
    assert [p["reaction_day"] for p in live.running_error(rows, ["B0"])] == ["2026-11-13"]


# ======================================================================== 3. companies and the surface
def test_price_path_is_indexed_to_the_pre_report_close_with_gaps_as_null(cal):
    rd = date(2026, 11, 6)                       # reaction day (after-close report on Thu 11-05)
    days = [cal.offset(rd, k) for k in companies.PATH_DAYS]
    values = {d.isoformat(): 50.0 for d in days}
    values[cal.offset(rd, -1).isoformat()] = 40.0        # pre-report close = 100 after indexing
    values[rd.isoformat()] = 44.0                         # +10 %
    del values[cal.offset(rd, 3).isoformat()]            # a missing bar
    values[cal.offset(rd, 4).isoformat()] = float("nan")  # a bar without a price counts as missing too
    out = companies.price_path(series(values), cal, rd)
    assert len(out) == len(companies.PATH_DAYS) == 26 and companies.PATH_DAYS[0] == -20 and companies.PATH_DAYS[-1] == 5
    assert out[companies.PATH_DAYS.index(-1)] == 100.0
    assert out[companies.PATH_DAYS.index(0)] == pytest.approx(110.0)
    assert out[companies.PATH_DAYS.index(3)] is None and out[companies.PATH_DAYS.index(4)] is None
    assert out[companies.PATH_DAYS.index(-20)] == pytest.approx(125.0)
    assert companies.price_path(None, cal, rd) == [None] * 26
    no_base = series({k: v for k, v in values.items() if k != cal.offset(rd, -1).isoformat()})
    assert companies.price_path(no_base, cal, rd) == [None] * 26


def test_theoretical_tier_rejects_a_strike_far_from_the_forward():
    chain = pd.DataFrame({"root": "AAA", "expiry": "2026-11-20", "cp": ["C", "P"], "strike": 100.0,
                          "bid": 1.0, "ask": 1.1, "theo": [3.0, 2.0]})
    out = surface.theo_move(chain, date(2026, 11, 16), 100.0, "AAA")
    assert out["implied_move"] == pytest.approx(5.0 / 101.0)                  # (3 + 2) / (100 + 3 - 2)
    far = chain.assign(theo=[30.0, 2.0])                                       # forward 128: strike 22 % away
    assert "implied_move" not in surface.theo_move(far, date(2026, 11, 16), 100.0, "AAA")
    assert "implied_move" not in surface.theo_move(chain, date(2026, 11, 23), 100.0, "AAA")      # no such expiry
    assert surface.theo_move(chain, date(2026, 11, 16), float("nan"), "AAA")["note"] == "no valid spot price"


def tiny_grid():
    arrays = {k: [None] for k in ("h_norm", "h_raw", "dte", "expiry", "iv30", "quality", "snapshot", "null_reason")}
    arrays["null_reason"] = ["no snapshot"]
    return {"meta": {"sessions": ["2026-11-13"], "newest_snapshot_utc": "2026-11-13T01:30:06Z", "height": "h", "unit": "u",
                     "live_window": ["2026-11-04", "2026-12-11"], "order": "o", "snapshots_used": [{"session": "2026-11-13", "snapshots": {}}],
                     "cells": {"total": 1, "quotes": 0, "theo": 0, "null": 1}},
            "tickers": [{"ticker": "AAA", "company": "Alpha", "tech": 0, "group": "none", **arrays}]}


GRID = tiny_grid()


def test_the_grid_is_cached_on_disk_by_its_inputs_and_survives_a_bad_cache(tmp_path, monkeypatch):
    builds = []
    monkeypatch.setattr(surface, "build_grid", lambda now_utc=None: builds.append(1) or GRID)
    state = {"fp": ("a",)}
    monkeypatch.setattr(surface, "fingerprint", lambda now_utc=None: state["fp"])
    assert surface.cached_grid(tmp_path) == GRID and len(builds) == 1
    assert surface.cached_grid(tmp_path) == GRID and len(builds) == 1          # same inputs: read from disk
    state["fp"] = ("b",)
    assert surface.cached_grid(tmp_path) == GRID and len(builds) == 2          # inputs changed: rebuilt
    (tmp_path / "surface-grid.json").write_text("{not json")
    assert surface.cached_grid(tmp_path) == GRID and len(builds) == 3          # corrupt cache: rebuilt, not an error
    blocked = tmp_path / "file"
    blocked.write_text("x")
    assert surface.cached_grid(blocked / "sub") == GRID                        # unwritable cache: still a result
    assert not list(tmp_path.glob("*.tmp"))


@pytest.mark.parametrize("stored", [
    "[]", "null", '"x"', "123", "{}", '{"key": "KEY", "grid": null}', '{"key": "KEY", "grid": []}',
    '{"key": "KEY", "grid": {"tickers": [1]}}', '{"key": "KEY", "grid": {"meta": {}, "tickers": []}}',
    '{"key": "OTHER", "grid": GRID}',
    '{"key": "KEY", "grid": {"meta": {"sessions": ["2026-11-13", "2026-11-14"]}, "tickers": []}}',
])
def test_a_cache_file_of_the_wrong_shape_is_a_miss_that_is_rebuilt_and_overwritten(tmp_path, monkeypatch, stored):
    import hashlib
    builds = []
    monkeypatch.setattr(surface, "build_grid", lambda now_utc=None: builds.append(1) or tiny_grid())
    monkeypatch.setattr(surface, "fingerprint", lambda now_utc=None: ("a",))
    key = hashlib.sha256(json.dumps(("a",), default=str).encode()).hexdigest()
    (tmp_path / "surface-grid.json").write_text(stored.replace("KEY", key).replace("GRID", json.dumps(tiny_grid())))
    assert surface.cached_grid(tmp_path) == tiny_grid() and len(builds) == 1
    assert surface.cached_grid(tmp_path) == tiny_grid() and len(builds) == 1      # the file was rewritten and is valid now


def test_a_grid_with_a_ragged_ticker_array_is_not_well_formed():
    g = tiny_grid()
    g["tickers"][0]["h_norm"] = [None, None]
    assert not surface.well_formed({"key": "k", "grid": g}, "k")
    assert surface.well_formed({"key": "k", "grid": tiny_grid()}, "k")


@pytest.mark.parametrize("edit", [
    lambda g: g["tickers"][0].update(tech="x"),                       # wrong scalar types
    lambda g: g["tickers"][0].update(tech=True),
    lambda g: g["tickers"][0].update(company=5),
    lambda g: g["tickers"][0].pop("company"),
    lambda g: g["tickers"][0].update(group="reported-ish"),
    lambda g: g["tickers"][0].pop("group"),
    lambda g: g["tickers"][0].update(report_date=20261113),
    lambda g: g["tickers"][0].update(implied_at_prediction="0.05"),
    lambda g: g["tickers"][0].update(h_norm=["0.02"]),               # wrong element types
    lambda g: g["tickers"][0].update(h_norm=[float("nan")]),         # NaN and infinities are not grid values
    lambda g: g["tickers"][0].update(h_raw=[float("inf")]),
    lambda g: g["tickers"][0].update(dte=[1.0]),                     # a float where an int is expected
    lambda g: g["tickers"][0].update(tech=1.0),
    lambda g: g["tickers"][0].update(tech=True),
    lambda g: g["tickers"][0].update(iv30=[float("nan")]),
    lambda g: g["meta"].update(cells={"total": 1.0, "quotes": 0, "theo": 0, "null": 1}),
    lambda g: g["meta"].update(snapshots_used=[{"session": "2026-11-13", "snapshots": {"x": 1.5}}]),
    lambda g: g["tickers"][0].update(dte=[1.5]) or g["tickers"][0].update(dte=["1"]),
    lambda g: g["tickers"][0].update(null_reason=[3]),
    lambda g: g["meta"].update(sessions=[20261113]),
    lambda g: g["meta"].update(live_window=["2026-11-04"]),
    lambda g: g["meta"].update(cells={"total": "1"}),
    lambda g: g["meta"].update(snapshots_used=[1]),
    lambda g: g["meta"].update(snapshots_used=[{"session": 1, "snapshots": {}}]),
    lambda g: g["meta"].update(snapshots_used=[{"session": "2026-11-13"}]),
    lambda g: g["meta"].update(snapshots_used=[{"session": "2026-11-13", "snapshots": {"x": "1"}}]),
    lambda g: g["meta"].update(snapshots_used=[{"session": "2026-11-13", "snapshots": []}]),
    lambda g: g["meta"].update(height=None),
    lambda g: g["meta"].pop("order"),
    lambda g: g["tickers"].append("AAA"),
])
def test_a_hand_edited_or_partial_cache_grid_is_not_well_formed(edit):
    g = tiny_grid()
    assert surface.well_formed({"key": "k", "grid": g}, "k")
    edit(g)
    assert not surface.well_formed({"key": "k", "grid": g}, "k")


def test_the_surface_matches_filings_against_the_build_time_it_is_given(tmp_path, monkeypatch, cal):
    # Cisco's 8-K was accepted 2026-11-12 21:06:24Z. Built before that moment it is a future row and is not
    # matched; built after, it moves the report to 11-12, after the close. The same file, only the build time differs.
    path = tmp_path / "item202_filings.csv"
    path.write_text(HEADER + filing_row("CSCO", "2026-11-12T21:06:24Z", acc="c1"))
    monkeypatch.setattr(live, "SEC_FILINGS", path)
    pred = pred_frame(dict(prediction_id="c_b0", ticker="CSCO", report_date="2026-11-11", expected_reaction_day="2026-11-12",
                           created_at_utc="2026-11-10T18:00:00Z"))[
        ["created_at_utc", "ticker", "report_date", "expected_session", "expected_reaction_day", "implied_move_at_prediction"]]
    uni = sources.universe()
    before = surface.reports(cal, uni, pred, now_utc=datetime(2026, 11, 12, 20, 0, tzinfo=timezone.utc))["CSCO"]
    after = surface.reports(cal, uni, pred, now_utc=datetime(2026, 11, 12, 22, 0, tzinfo=timezone.utc))["CSCO"]
    assert (before["report_date"], before["session"]) == ("2026-11-11", "after_close") and "SEC 8-K time" not in before["source"]
    assert (after["report_date"], after["session"]) == ("2026-11-12", "after_close") and "SEC 8-K time" in after["source"]


def test_the_build_time_reaches_the_grid_builder_and_the_cache_key(tmp_path, monkeypatch):
    t = datetime(2026, 11, 12, 20, 0, tzinfo=timezone.utc)
    seen = {}
    monkeypatch.setattr(surface, "fingerprint", lambda now_utc=None: seen.setdefault("fingerprint", now_utc) and ("a",))
    monkeypatch.setattr(surface, "build_grid", lambda now_utc=None: seen.setdefault("build", now_utc) and tiny_grid())
    surface.cached_grid(tmp_path, now_utc=t)
    assert seen == {"fingerprint": t, "build": t}
    seen.clear()
    monkeypatch.setattr(surface, "cached_grid", lambda cache_folder=None, refresh=False, now_utc=None: seen.setdefault("cached", now_utc) and tiny_grid())
    monkeypatch.setattr(surface, "surface_payload", lambda grid, now_utc, source: grid)
    surface.build_surface(t, cache_folder=tmp_path)
    assert seen == {"cached": t}


def test_the_surface_fingerprint_counts_the_filing_rows_after_the_build_time(tmp_path, monkeypatch):
    path = tmp_path / "item202_filings.csv"
    path.write_text(HEADER + filing_row("AAA", "2026-11-12T21:06:24Z", acc="a1") + filing_row("BBB", "2026-11-13T21:06:24Z", acc="b1")
                    + filing_row("CCC", "", acc="c1"))                                       # an unreadable time is not "after"
    monkeypatch.setattr(live, "SEC_FILINGS", path)
    at = lambda day: surface.fingerprint(datetime(2026, 11, day, 22, 0, tzinfo=timezone.utc))[2]
    assert [at(11), at(12), at(13)] == [2, 1, 0]                                              # a grid built under one time is not served under another
    assert live.filings_after(datetime(2026, 11, 12, 22, 0), path) == 1                       # a naive time is UTC
    assert live.filings_after(datetime(2026, 11, 12, 22, 0, tzinfo=timezone.utc), tmp_path / "missing.csv") is None


def test_the_surface_fingerprint_covers_the_snapshots_and_the_rule_code():
    fp = surface.fingerprint()
    names = [f[0] for f in fp[0]]
    assert any(n.endswith("_chains.csv.gz") for n in names) and "predictions.csv" in names
    assert "item202_filings.csv" in names and "QQQ.csv.gz" in names
    assert "AAPL.json" in names                                                # the Alpha Vantage histories
    assert len(fp[1]) == 64                                                    # hash of src/live.py & co.


def test_the_surface_fingerprint_changes_with_the_v1_filing_rule_and_the_av_histories(monkeypatch):
    base = surface.fingerprint()
    real = Path.read_bytes
    monkeypatch.setattr(Path, "read_bytes", lambda self: real(self) + (b"x" if self.parent.name == "v1" and self.name == "live.py" else b""))
    assert surface.fingerprint()[1] != base[1]                                 # editing app/api/v1/live.py invalidates the grid
    monkeypatch.undo()
    real_stat = Path.stat

    def stat(self, *a, **k):
        r = real_stat(self, *a, **k)
        if self.name == "AAPL.json":
            return type("S", (), {"st_size": r.st_size + 1, "st_mtime_ns": r.st_mtime_ns})()
        return r

    monkeypatch.setattr(Path, "stat", stat)
    assert surface.fingerprint()[0] != base[0]                                 # a changed AV history invalidates it


def test_the_cache_dir_is_a_user_folder_outside_the_repository_keyed_by_this_checkout(monkeypatch):
    monkeypatch.delenv("EARNINGS_CACHE_DIR", raising=False)
    d = paths.cache_dir()
    assert ROOT not in d.parents and d.parent.name == "earnings" and d.name.startswith(ROOT.name + "-")
    monkeypatch.setenv("EARNINGS_CACHE_DIR", "/somewhere/else")
    assert paths.cache_dir().parent == Path("/somewhere/else") and paths.cache_base() == Path("/somewhere/else")


def test_report_group_reads_a_past_report_without_a_snapshot_column_as_reported():
    grid = {"2026-11-10", "2026-11-12", "2026-11-13"}                    # 2026-11-11 has no snapshot column
    assert surface.report_group(None, grid) == "none"
    assert surface.report_group({"reaction_day": "2026-11-12"}, grid) == "reported"
    assert surface.report_group({"reaction_day": "2026-11-13"}, grid) == "reported"      # the last column itself
    assert surface.report_group({"reaction_day": "2026-11-11"}, grid) == "reported"      # past, but no column of its own
    assert surface.report_group({"reaction_day": "2026-11-05"}, grid) == "reported"      # before the first column
    assert surface.report_group({"reaction_day": "2026-11-16"}, grid) == "upcoming"      # after the last column: still ahead
    assert surface.report_group({"reaction_day": "2026-11-14"}, grid) == "upcoming"      # a weekend release rolls on, still after
    assert surface.report_group({"reaction_day": "2026-11-16"}, set()) == "upcoming"     # no grid at all


def grid_with_reports():
    sessions = ["2026-11-10", "2026-11-12", "2026-11-13"]
    arrays = {k: [None] * 3 for k in ("h_norm", "h_raw", "dte", "expiry", "iv30", "quality", "snapshot")}
    arrays["null_reason"] = ["no snapshot"] * 3

    def row(ticker, group, reaction=None):
        keys = {"report_date": None} if reaction is None else {
            "report_date": reaction, "session": "after_close", "reaction_day": reaction, "last_pre_session": "2026-11-10"}
        return {"ticker": ticker, "company": ticker, "tech": 0, "group": group, **keys, **arrays}

    return {"meta": {"sessions": sessions, "newest_snapshot_utc": None, "height": "h", "unit": "u",
                     "live_window": ["2026-11-04", "2026-12-11"], "order": "o", "snapshots_used": [], "cells": {"total": 9}},
            "tickers": [row("INGRID", "reported", "2026-11-12"), row("GAP", "reported", "2026-11-11"),
                        row("AHEAD", "upcoming", "2026-11-16"), row("NONE", "none")]}


@web
def test_the_surface_payload_gives_a_reported_report_with_no_column_a_null_after_release_index(models):
    payload = surface.surface_payload(grid_with_reports(), NOW, "live")
    by = {t.ticker: t for t in payload.tickers}
    assert [(t.group, t.reaction_session_index) for t in (by["INGRID"], by["GAP"], by["AHEAD"], by["NONE"])] == [
        ("reported", 1), ("reported", None), ("soon", None), ("rest", None)]
    assert by["GAP"].last_pre_session_index == 0 and by["NONE"].report_session_index is None
    text = models.SurfaceTicker.model_fields["group"].description
    assert "no snapshot ran" in text and "reaction_session_index" in text                 # documented where a client reads it
    assert "null" in models.SurfaceTicker.model_fields["reaction_session_index"].description.lower()


# ======================================================================== 3a. the row guard, the cache folders
def test_the_guard_counts_unique_ids_not_rows(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path))
    ids = [f"P{i}" for i in range(34)]
    sources.record_rows({"predictions": (34, ids)})          # 38 rows holding 34 ids are recorded as 34
    sources.guard_rows("predictions", len(set(ids)), ids)     # the same 34 ids in 34 rows: nothing lost
    with pytest.raises(ValueError):
        sources.guard_rows("predictions", 30, ids[:30])


def test_the_reset_hint_says_to_repair_the_file_first():
    assert sources.RESET_HINT.startswith("Repair the input file first")
    assert sources.RECORD in sources.RESET_HINT and "python -m app.api.v1.paths" in sources.RESET_HINT
    assert sources.RESET_HINT.index("Repair") < sources.RESET_HINT.index("delete")


def write_record(tmp_path, monkeypatch, text):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path))
    folder = paths.cache_dir()
    folder.mkdir(parents=True, exist_ok=True)
    (folder / sources.RECORD).write_text(text)


@pytest.mark.parametrize("n", ['"abc"', "null", "[1]", "true", "1.5", "-3", "1e999", "Infinity", "NaN", "{}"])
def test_an_unusable_count_is_a_clear_error_with_the_reset_hint_never_an_overflow(tmp_path, monkeypatch, n):
    write_record(tmp_path, monkeypatch, '{"version": 2, "filings": {"n": %s, "ids": ["a"]}}' % n)
    with pytest.raises(ValueError) as e:
        sources.guard_rows("filings", 5, ["a"])
    assert "unusable count" in str(e.value) and "Repair the input file first" in str(e.value)
    assert type(e.value) is ValueError                                    # not an OverflowError or a bare conversion error


@pytest.mark.parametrize("n", ['"abc"', "null", "[1]", "true", "1e999", "Infinity"])
def test_a_real_loss_is_caught_by_the_id_check_before_an_unusable_count_is_even_parsed(tmp_path, monkeypatch, n):
    write_record(tmp_path, monkeypatch, '{"version": 2, "filings": {"n": %s, "ids": ["a", "b", "c"]}}' % n)
    with pytest.raises(ValueError, match="gone") as e:
        sources.guard_rows("filings", 1, ["a"])                           # b and c are lost
    assert "b, c" in str(e.value) and "Repair the input file first" in str(e.value)


@pytest.mark.parametrize("entry", ['"x"', "[1, 2]", "null", '{"n": 3, "ids": "abc"}', '{"n": 3, "ids": [["a"]]}',
                                   '{"n": 3, "ids": [true]}', '{"n": 3, "ids": {"a": 1}}'])
def test_an_unusable_entry_is_a_clear_error_with_the_reset_hint(tmp_path, monkeypatch, entry):
    write_record(tmp_path, monkeypatch, '{"version": 2, "filings": %s}' % entry)
    with pytest.raises(ValueError, match="unusable entry") as e:
        sources.guard_rows("filings", 3, ["a"])
    assert "Repair the input file first" in str(e.value)


def test_a_record_that_is_not_json_is_logged_once_and_switches_the_guard_off_until_rewritten(tmp_path, monkeypatch, caplog):
    for text in ("{broken", "[1, 2]"):
        write_record(tmp_path, monkeypatch, text)
        caplog.clear()
        with caplog.at_level("WARNING"):
            record = sources.load_record()
            sources.guard_rows("filings", 1, ["a"], record)               # the same loaded record serves every guard
            sources.guard_rows("predictions", 1, ["a"], record)
        assert caplog.text.count("guard is off") == 1, text
    paths.cache_dir().joinpath(sources.RECORD).unlink()
    caplog.clear()
    with caplog.at_level("WARNING"):
        sources.guard_rows("filings", 1, ["a"])                           # no record at all: the normal first run
    assert caplog.text == ""


def test_an_older_record_without_a_version_is_checked_by_ids_only_and_migrated_by_the_next_write(tmp_path, monkeypatch):
    ids = [f"P{i}" for i in range(34)]
    write_record(tmp_path, monkeypatch, json.dumps({"predictions": {"n": 38, "ids": ids}}))     # n counted raw rows (38)
    sources.guard_rows("predictions", 34, ids)                            # 34 unique < 90 % of 38, but every id is present
    with pytest.raises(ValueError, match="gone"):
        sources.guard_rows("predictions", 33, ids[1:])                    # ids are still enforced
    sources.record_rows({"predictions": (34, ids)})
    rec = json.loads((paths.cache_dir() / sources.RECORD).read_text())
    assert rec["version"] == sources.RECORD_VERSION and rec["predictions"]["n"] == 34
    with pytest.raises(ValueError, match="down from 34"):
        sources.guard_rows("predictions", 20, ids)                        # the count rule applies from now on
    sources.record_rows({"filings": (5, ["f"])})                          # another input keeps the first one's entry
    assert json.loads((paths.cache_dir() / sources.RECORD).read_text())["predictions"]["n"] == 34


def test_touch_marks_a_cache_folder_with_its_checkout_and_prune_removes_only_dead_ones(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "base"))
    alive, gone = tmp_path / "alive" / "repo", tmp_path / "gone" / "repo"
    alive.mkdir(parents=True)
    gone.mkdir(parents=True)
    (gone.parent / "beside.txt").write_text("x")              # the folder holds something else, so it is a folder, not a mount point
    own = paths.touch(alive)
    dead = paths.touch(gone)
    assert (own / paths.MARKER).read_text().strip() == str(alive.resolve()) and own != dead
    unmarked = paths.cache_base() / "unmarked"
    unmarked.mkdir()
    (unmarked / "keep.txt").write_text("x")
    (paths.cache_base() / "stray-file.txt").write_text("x")
    monkeypatch.setattr(paths, "ROOT", alive)
    (dead / "surface-grid.json").write_text("{}")
    import shutil
    shutil.rmtree(gone)                                       # that checkout is deleted
    assert paths.prune() == [dead]
    assert not dead.exists() and own.exists() and unmarked.exists() and (paths.cache_base() / "stray-file.txt").exists()
    assert paths.prune() == []                                # nothing more to do
    assert paths.prune(tmp_path / "does-not-exist") == []      # a missing base is not an error
    monkeypatch.setattr(paths, "ROOT", gone)                  # even if this checkout's root vanished, its own folder stays
    own2 = paths.touch(alive)
    assert own2.exists() and paths.prune() == []


def test_prune_requires_an_absolute_marker_a_matching_folder_name_and_a_checkout_that_is_certainly_gone(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "base"))
    base = paths.cache_base()
    base.mkdir()
    monkeypatch.setattr(paths, "ROOT", tmp_path / "me")
    gone_root = tmp_path / "disk" / "repo"                      # parent exists, checkout deleted: certainly gone
    gone_root.parent.mkdir()
    (gone_root.parent / "beside.txt").write_text("x")           # not empty: a folder that lost a checkout

    def folder(root, marker=None, name=None):
        f = base / (name or paths.cache_dir(root).name)
        f.mkdir()
        (f / paths.MARKER).write_text(str(root) if marker is None else marker)
        (f / "surface-grid.json").write_text("{}")
        return f

    dead = folder(gone_root)
    relative = folder(gone_root, marker="relative/path", name="rel-aaaa")           # not an absolute path
    renamed = folder(gone_root, name="someone-elses-folder")                       # name is not the one computed for the marker
    unmounted = folder(tmp_path / "Volumes" / "External" / "work" / "repo")        # parent volume missing: unknown, not gone
    elsewhere = folder(tmp_path / "other" / "repo", marker=str(tmp_path / "other" / "repo2"))   # marker names another root
    live = tmp_path / "live" / "repo"
    live.mkdir(parents=True)
    alive = folder(live)
    assert paths.prune() == [dead]
    assert not dead.exists() and all(f.exists() for f in (relative, renamed, unmounted, elsewhere, alive))
    # a root that cannot be examined right now is unknown too, never deleted
    denied_root = tmp_path / "denied" / "repo"
    denied_root.parent.mkdir()
    denied = folder(denied_root)
    real_stat = os.stat

    def stat(path, *a, **k):
        if str(path) == str(denied_root):
            raise PermissionError("no access")
        return real_stat(path, *a, **k)

    monkeypatch.setattr(os, "stat", stat)
    assert paths.prune() == [] and denied.exists()


def make_cache_folder(tmp_path, monkeypatch, root):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "base"))
    monkeypatch.setattr(paths, "ROOT", tmp_path / "me")
    root.mkdir(parents=True, exist_ok=True)
    folder = paths.touch(root)
    root.rmdir()                                                 # the checkout is deleted
    return folder


def test_prune_keeps_the_cache_of_a_checkout_whose_volume_left_an_empty_mount_point(tmp_path, monkeypatch):
    mount_point = tmp_path / "usb"                               # the unmounted volume's folder: it exists, and is empty
    folder = make_cache_folder(tmp_path, monkeypatch, mount_point / "repo")
    assert mount_point.is_dir() and not any(mount_point.iterdir())
    assert paths.prune() == [] and folder.exists()               # a deleted checkout looks the same: when in doubt, keep
    (mount_point / "other-repo").mkdir()                         # the folder holds something else: the checkout really is gone
    assert paths.prune() == [folder] and not folder.exists()


def test_prune_keeps_the_cache_when_the_nearest_existing_ancestor_is_a_mount_point(tmp_path, monkeypatch):
    mount_point = tmp_path / "disk"
    folder = make_cache_folder(tmp_path, monkeypatch, mount_point / "repo")
    (mount_point / "other-repo").mkdir()
    real = os.path.ismount
    monkeypatch.setattr(os.path, "ismount", lambda p: str(p) == str(mount_point) or real(p))
    assert paths.prune() == [] and folder.exists()               # a mounted volume's files may just be offline
    monkeypatch.setattr(os.path, "ismount", real)
    assert paths.prune() == [folder]                             # an ordinary folder: gone


def test_prune_keeps_the_cache_of_anything_under_a_folder_where_volumes_are_mounted(tmp_path, monkeypatch):
    volumes = tmp_path / "Volumes"
    folder = make_cache_folder(tmp_path, monkeypatch, volumes / "External" / "repo")
    (volumes / "External" / "other-repo").mkdir()                # written to while unmounted, say: not empty
    assert {"/Volumes", "/mnt", "/media", "/run/media"} <= set(paths.REMOVABLE_ROOTS)
    monkeypatch.setattr(paths, "REMOVABLE_ROOTS", (str(volumes),))
    assert paths._removable(volumes / "External" / "repo") and not paths._removable(tmp_path / "elsewhere" / "repo")
    assert paths.prune() == [] and folder.exists()


def test_urls_in_any_case_become_url_without_losing_the_quote_or_leaving_one():
    assert publish.error_summary(RuntimeError('GET "HTTPS://example.com/a?b=1" failed')) == 'RuntimeError: GET "<url>" failed'
    assert publish.error_summary(RuntimeError("see (Http://h/p) and 'ftp://h/x'")) == "RuntimeError: see (<url>) and '<url>'"
    assert publish.error_summary(RuntimeError("HTTP://a/b/c")) == "RuntimeError: <url>"
    assert "https:" not in publish.error_summary(RuntimeError("x https://h/p/q y"))


@pytest.mark.parametrize("message,expected", [
    ("see https://h/a)?token=SECRET end", "see <url> end"),                            # a ")" inside the URL does not end it
    ("see https://h/a]?token=SECRET end", "see <url> end"),
    ('q "https://h/a b?token=SECRET" r', 'q "<url>" r'),                               # a quoted URL with a space
    ("x <https://h/a?token=SECRET> y", "x <url> y"),
    ("x <https://h/a b?token=SECRET> y", "x <url> y"),
    ("open file:///Users/me/My Docs/secret file.txt now", "open <url>"),               # a file:// URL containing a space
    ('open "file:///Users/me/My Docs/x y.txt" now', 'open "<url>" now'),
    ("(https://h/a?t=1)", "(<url>)"),                                                  # sentence punctuation is kept
    ("go to HTTP://h/p.", "go to <url>."),
])
def test_a_url_never_leaks_its_tail_after_a_closing_character(message, expected):
    got = publish.error_summary(RuntimeError(message))
    assert got == "RuntimeError: " + expected
    for leak in ("SECRET", "token", "Docs", "secret file", "x y", "Users"):
        assert leak not in got


@pytest.mark.parametrize("message", ["http://" + "." * 32_000, "<http://" * 20_000, "'http://a " * 20_000,
                                     "https://h/" + "a:" * 50_000, "x " * 500 + "http://" + "." * 32_000])
def test_an_adversarial_error_message_is_cut_before_it_is_scrubbed_so_it_cannot_stall_the_publish(message):
    import time
    start = time.perf_counter()
    out = publish.error_summary(RuntimeError(message))
    assert time.perf_counter() - start < 1.0                       # 5 s for the first one before the cap
    assert len(out) <= 200 and out.startswith("RuntimeError")
    start = time.perf_counter()
    publish._scrub_urls(message)                                   # the helper caps by itself too
    assert time.perf_counter() - start < 1.0


@pytest.mark.parametrize("opening,url,tail", [
    ('"', "https://h/a?token=SECRET", " and more text with SECRET inside"),
    ("'", "http://h/a b", " c?token=SECRET d"),
    ("<", "https://h/a?token=SECRET", " trailing words SECRET"),
    ('"', "HTTPS://h/a", " SECRET"),
])
def test_a_cut_inside_a_quoted_or_bracketed_url_leaves_no_tail_behind(opening, url, tail):
    limit = publish.MESSAGE_LIMIT
    for inside in range(url.index("://") + 3, len(url) + len(tail)):                  # the cut falls at every point after the scheme
        pad = "x " * ((limit - len(opening) - inside) // 2) + "x" * ((limit - len(opening) - inside) % 2)
        message = pad + opening + url + tail + " z" * limit
        assert len(pad) + len(opening) + inside == limit
        assert publish._cap(message) == pad, inside                              # everything from the unterminated opening is gone
        assert publish._scrub_urls(message) == pad, inside                      # nothing of the URL or its tail is left


def test_the_cap_drops_from_an_unterminated_quote_or_bracket_only_when_it_cut_something():
    limit = publish.MESSAGE_LIMIT
    pad = "x " * ((limit - 60) // 2)
    cut = publish._cap(pad + 'see "https://h/a b c d e f g h' + " tail" * 100)
    assert cut == pad + "see "                                           # from the opening quote on
    assert publish._cap(pad + "see <https://h/a b c" + " tail" * 100) == pad + "see "
    terminated = pad + 'see "https://h/a" done' + " x" * limit
    assert publish._cap(terminated).startswith(pad + 'see "https://h/a" done')     # a closed URL is kept for the patterns
    assert publish._cap("short 'https://h/a b") == "short 'https://h/a b"          # nothing was cut: untouched
    assert publish._cap(pad + "it's fine " + "y" * limit).endswith("it's fine " + "y" * (limit - len(pad) - len("it's fine ")))


def test_the_message_cap_keeps_a_url_near_the_start_scrubbed_and_drops_what_lies_beyond_it():
    secret = "https://h/a?token=SECRET"
    out = publish.error_summary(RuntimeError(f"GET {secret} failed " + "x" * 5000 + secret))
    assert out == "RuntimeError: GET <url> failed " + "x" * (200 - len("RuntimeError: GET <url> failed "))
    assert "SECRET" not in out and publish.MESSAGE_LIMIT >= 200
    assert publish._scrub_urls("a " * publish.MESSAGE_LIMIT + secret) == "a " * (publish.MESSAGE_LIMIT // 2)    # beyond the cap: cut, never half-scrubbed


def test_the_row_guard_record_is_written_only_after_the_copy_is_written_and_kept(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    events = []
    files = publish.V1Files({"meta.json": "{}"})
    files.record = {"predictions": (2, ["a", "b"])}
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: files)
    monkeypatch.setattr(sources, "record_rows", lambda rec: events.append(("record", rec)))
    real_remember = publish._remember
    monkeypatch.setattr(publish, "_remember", lambda v1, keep: (events.append(("remember", None)), real_remember(v1, keep)))
    assert publish.write_v1(tmp_path / "ok", NOW) is True
    assert [e[0] for e in events] == ["remember", "record"] and events[1][1] == files.record
    # a failure while writing the files (after the build) leaves no record
    events.clear()
    real = publish.write_atomic
    monkeypatch.setattr(publish, "write_atomic", lambda path, text: (_ for _ in ()).throw(OSError("full")) if path.name == "meta.json" else real(path, text))
    assert publish.write_v1(tmp_path / "bad", NOW) is False
    assert events == []


def test_a_last_good_copy_that_could_not_be_kept_does_not_advance_the_record(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    files = publish.V1Files({"meta.json": "{}"})
    files.record = {"predictions": (2, ["a", "b"])}
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: files)
    calls = []
    monkeypatch.setattr(sources, "record_rows", lambda rec: calls.append(rec))
    monkeypatch.setattr(shutil, "copytree", lambda *a, **k: (_ for _ in ()).throw(PermissionError("denied")))
    assert publish.write_v1(tmp_path / "out", NOW) is True            # the publish itself still succeeded
    assert calls == [] and "last-good copy not kept" in capsys.readouterr().err
    assert (tmp_path / "out" / "v1" / "meta.json").exists()
    monkeypatch.undo()
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: files)
    monkeypatch.setattr(sources, "record_rows", lambda rec: calls.append(rec))
    assert publish.write_v1(tmp_path / "out2", NOW) is True and calls == [files.record]
    assert publish._remember(tmp_path, None) is False                  # no cache folder at all: nothing kept


def test_a_good_publish_prunes_the_cache_folders_of_deleted_checkouts(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: {"meta.json": "{}"})
    gone = tmp_path / "gone"
    gone.mkdir()
    dead = paths.touch(gone)
    gone.rmdir()
    assert dead.exists()
    assert publish.write_v1(tmp_path / "out", NOW) is True
    assert not dead.exists() and paths.cache_dir().exists()


# ======================================================================== 3b. confidence intervals
def test_paired_ci95_matches_a_hand_calculation():
    pytest.importorskip("scipy")
    from app.api.v1 import tables
    from scipy import stats
    # n = 11 pairs, mean difference 0.5, standard error 0.2: t = 2.5 on 10 degrees of freedom; the 97.5 %
    # point of t(10) is 2.228139 (table value), so the interval is 0.5 +- 2.228139 * 0.2 = [0.054372, 0.945628].
    p = 2 * stats.t.sf(2.5, 10)
    low, high = tables.paired_ci95(0.5, p, 11)
    assert low == pytest.approx(0.5 - 2.228139 * 0.2, abs=1e-5) and high == pytest.approx(0.5 + 2.228139 * 0.2, abs=1e-5)
    low2, high2 = tables.paired_ci95(-0.5, p, 11)                                  # the sign of the difference mirrors it
    assert (low2, high2) == pytest.approx((-high, -low))
    # from the p-value as it is published (6 digits): still within a hair
    low3, high3 = tables.paired_ci95(0.5, round(p, 6), 11)
    assert low3 == pytest.approx(low, abs=1e-4) and high3 == pytest.approx(high, abs=1e-4)
    # p = 0.05 puts a bound exactly on zero
    low4, high4 = tables.paired_ci95(0.3, 0.05, 30)
    assert low4 == pytest.approx(0.0, abs=1e-9) and high4 > 0.5


@pytest.mark.parametrize("args", [(float("inf"), 0.1, 10), (float("-inf"), 0.1, 10), (1e308, 0.5, 3)])
def test_paired_ci95_is_null_for_an_infinite_difference_never_nan_or_inf(args):
    pytest.importorskip("scipy")
    from app.api.v1 import tables
    assert tables.paired_ci95(*args) == (None, None)


@pytest.mark.parametrize("args", [(None, 0.1, 10), (0.1, None, 10), (0.1, 0.1, None), (0.1, 0.1, 1), (0.1, 0.0, 10),
                                  (0.1, 1.0, 10), (0.0, 0.5, 10), (float("nan"), 0.5, 10), ("x", 0.5, 10)])
def test_paired_ci95_is_null_where_it_cannot_be_derived(args):
    pytest.importorskip("scipy")
    from app.api.v1 import tables
    assert tables.paired_ci95(*args) == (None, None)


# ======================================================================== 3c. the frozen model's validation row
def write_artifact(folder, version, **fields):
    folder.mkdir(exist_ok=True)
    (folder / f"{version}.json").write_text(json.dumps({"version": version, **fields}))


SPEC_RIDGE = {"family": "ridge", "feature_set": "v1", "params": {"alpha": 1.0}, "target": "abs_move",
              "winsorize": False, "log_target": False, "pca": None}
VALIDATION_ROWS = [{"model": "b0", "family": "b0", "feature_set": "history"},
                   {"model": "ridge_v1", "family": "ridge", "feature_set": "v1"},
                   {"model": "knn_v1", "family": "knn", "feature_set": "v1"}]
SELECTED = {"regression": {"ridge_v1": SPEC_RIDGE,
                           "knn_v1": {**SPEC_RIDGE, "family": "knn", "params": {"n_neighbors": 25}}}}
LIVE = (("B0", "b0-2026-11-04"), ("v1", "v1-2026-12-01"))          # names that appear nowhere in the code


def test_the_frozen_models_row_comes_from_its_artifact_not_from_a_name_in_the_code(tmp_path):
    from app.api.v1 import tables
    write_artifact(tmp_path, "v1-2026-12-01", label="ridge_v1", spec=SPEC_RIDGE)
    rows, frozen = tables.live_model_rows(VALIDATION_ROWS, SELECTED, tmp_path, LIVE)
    assert rows == {"B0": "b0", "v1": "ridge_v1"}               # the baseline is found by name, the model by its artifact
    assert frozen == {"ridge_v1"}                                # the baseline has no artifact: not "frozen"
    write_artifact(tmp_path, "v1-2026-12-01", label="renamed_in_the_label", spec=SPEC_RIDGE)   # no row of that name:
    assert tables.live_model_rows(VALIDATION_ROWS, SELECTED, tmp_path, LIVE)[0]["v1"] == "ridge_v1"   # found by its spec
    assert tables.live_model_rows(VALIDATION_ROWS, None, tmp_path, LIVE) == ({"B0": "b0"}, set())      # no selected specs: not verifiable, so not derived
    write_artifact(tmp_path, "v1-2026-12-01", label="ridge_v1", spec=SPEC_RIDGE)
    assert tables.live_model_rows(VALIDATION_ROWS, None, tmp_path, LIVE) == ({"B0": "b0"}, set())      # not even by its own label


@pytest.mark.parametrize("why,artifact,selected", [
    ("artifact missing", None, SELECTED),
    ("artifact unreadable", "{not json", SELECTED),
    ("artifact without a spec", {"label": "ridge_v1"}, SELECTED),
    ("a spec changed after the freeze", {"label": "ridge_v1", "spec": {**SPEC_RIDGE, "params": {"alpha": 9.0}}}, SELECTED),
    ("a label whose row is another family", {"label": "knn_v1", "spec": SPEC_RIDGE}, SELECTED),
    ("a different log_target and no selected specs to check it", {"label": "ridge_v1", "spec": {**SPEC_RIDGE, "log_target": True}}, None),
    ("a different log_target and no selected entry for the row", {"label": "ridge_v1", "spec": {**SPEC_RIDGE, "log_target": True}},
     {"regression": {"knn_v1": SELECTED["regression"]["knn_v1"]}}),
    ("selected specs without a regression section", {"label": "ridge_v1", "spec": SPEC_RIDGE}, {"classification": {}}),
    ("a different log_target in the selected spec", {"label": "ridge_v1", "spec": {**SPEC_RIDGE, "log_target": True}}, SELECTED),
    ("a label that is a list", {"label": ["ridge_v1"], "spec": SPEC_RIDGE}, SELECTED),
    ("a label that is a number", {"label": 5, "spec": SPEC_RIDGE}, SELECTED),
    ("a label that is null", {"label": None, "spec": SPEC_RIDGE}, SELECTED),
    ("an artifact without a label", {"spec": SPEC_RIDGE}, SELECTED),
    ("a dict label", {"label": {"a": 1}, "spec": SPEC_RIDGE}, SELECTED),
    ("no row has that label or spec", {"label": "gone", "spec": {**SPEC_RIDGE, "feature_set": "zz"}}, SELECTED),
    ("two rows with the same spec", {"label": "gone", "spec": SPEC_RIDGE},
     {"regression": {"ridge_v1": SPEC_RIDGE, "knn_v1": SPEC_RIDGE}}),
])
def test_a_frozen_models_row_is_absent_when_it_cannot_be_derived(tmp_path, why, artifact, selected):
    from app.api.v1 import tables
    if isinstance(artifact, dict):
        write_artifact(tmp_path, "v1-2026-12-01", **artifact)
    elif artifact:
        (tmp_path / "v1-2026-12-01.json").write_text(artifact)
    rows, frozen = tables.live_model_rows(VALIDATION_ROWS, selected, tmp_path, LIVE)
    assert "v1" not in rows and not frozen, why
    assert rows == {"B0": "b0"}                                   # the other model is unaffected


def test_the_baseline_row_needs_exactly_one_match(tmp_path):
    from app.api.v1 import tables
    twice = VALIDATION_ROWS + [{"model": "B0", "family": "b0", "feature_set": "history"}]
    assert tables.live_model_rows(twice, SELECTED, tmp_path, LIVE)[0] == {}
    assert tables.live_model_rows([], SELECTED, tmp_path, LIVE) == ({}, set())


@web
def test_validation_flags_the_frozen_row_and_maps_the_live_models_to_their_rows(bodies, models):
    v = models.ValidationPayload.model_validate_json(bodies["validation"])
    meta = models.Meta.model_validate_json(bodies["meta"])
    assert v.live_model_rows == {"B0": "b0", "v0": "linear_v0"}
    assert [r.model for r in v.regression if r.frozen_for_live_test] == ["linear_v0"]
    assert set(v.live_model_rows) <= {m.key for m in meta.models}
    assert set(v.live_model_rows.values()) <= {r.model for r in v.regression}
    artifact = json.loads((ROOT / "models" / "v0-2026-11-04.json").read_text())
    assert artifact["label"] == "linear_v0"                       # what the mapping rests on
    # the artifact predates the method trim: its `log_target: false` is the trimmed specs' meaning
    assert v.selected.regression["linear_v0"].model_dump() == {k: x for k, x in artifact["spec"].items()
                                                               if k != "log_target"}
    assert artifact["spec"].get("log_target", False) is False


@web
def test_validation_has_no_frozen_row_and_no_mapping_when_the_files_are_missing(models, monkeypatch, tmp_path):
    from app.api.v1 import tables
    monkeypatch.setattr(tables, "MODELS_DIR", tmp_path)           # no artifacts at all
    v = tables.build_validation(NOW)
    assert v.live_model_rows == {"B0": "b0"} and not any(r.frozen_for_live_test for r in v.regression)   # the baseline needs none
    monkeypatch.setattr(tables, "LIVE_MODELS", (("v0", "v0-2026-11-04"),))     # only the model that needs one
    v = tables.build_validation(NOW)
    assert v.live_model_rows is None and not any(r.frozen_for_live_test for r in v.regression)


# ======================================================================== 4. caches: see tests/test_app_api_v1_cache.py


# ======================================================================== 5. the static copy's fallbacks
def run_publish(out: Path, *, block_pydantic: bool, cache_folder: Path):
    code = ("import sys\n" + ("sys.modules['pydantic'] = None\n" if block_pydantic else "") +
            "from pathlib import Path\nfrom app.api import publish\npublish.publish(Path(sys.argv[1]))\n")
    env = {**os.environ, "EARNINGS_CACHE_DIR": str(cache_folder)}
    return subprocess.run([sys.executable, "-c", code, str(out)], cwd=ROOT, env=env, capture_output=True, text=True,
                          timeout=300)


@pytest.mark.skipif(not (PROCESSED / "events.csv").exists(), reason="data/processed is missing")
def test_publish_writes_the_v0_files_and_exits_zero_even_when_pydantic_cannot_be_imported(tmp_path):
    out = tmp_path / "site"
    r = run_publish(out, block_pydantic=True, cache_folder=tmp_path / "cache")
    assert r.returncode == 0, r.stderr[-800:]                      # a non-zero exit would stop deploy/sync.sh
    assert (out / "snapshot.json").exists() and (out / "jobs.json").exists()
    snap = json.loads((out / "snapshot.json").read_text())
    assert snap["source"] == "static" and set(snap) >= {"meta", "live", "results", "health"}
    status = json.loads((out / "v1" / "_status.json").read_text())
    assert status["ok"] is False and status["stale"] is False and status["last_good_at_utc"] is None
    assert "pydantic" in status["error"] or "ImportError" in status["error"]
    assert [p.name for p in (out / "v1").iterdir()] == ["_status.json"]      # nothing half written
    assert "v1 static copy not refreshed" in r.stderr


def fake_v1(monkeypatch, files):
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: files)


def test_a_good_v1_run_writes_every_file_and_a_status_and_keeps_a_last_good_copy(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    fake_v1(monkeypatch, {"meta.json": "{}", "companies/AAA.json": "{\"t\":1}"})
    out = tmp_path / "out"
    assert publish.write_v1(out, NOW) is True
    status = json.loads((out / "v1" / "_status.json").read_text())
    assert status == {"ok": True, "checked_at_utc": "2026-11-14T15:00:00Z", "stale": False,
                      "last_good_at_utc": "2026-11-14T15:00:00Z", "error": None}
    assert (out / "v1" / "companies" / "AAA.json").read_text() == "{\"t\":1}"
    assert (paths.cache_dir() / publish.LAST_GOOD / "meta.json").exists()
    assert not list(tmp_path.rglob("*.tmp"))


def test_a_failed_v1_run_restores_the_last_good_copy_marked_stale_and_hides_paths(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    fake_v1(monkeypatch, {"meta.json": "{\"old\":1}", "companies/AAA.json": "{}"})
    publish.write_v1(tmp_path / "first", NOW)

    def boom(now_utc=None):
        raise RuntimeError("cannot read /Users/remy/secret/data.csv and C:\\x\\y.csv")

    monkeypatch.setattr(publish, "build_v1", boom)
    out = tmp_path / "second"
    later = datetime(2026, 11, 14, 15, 5, tzinfo=timezone.utc)
    assert publish.write_v1(out, later) is False                   # returns, never raises
    status = json.loads((out / "v1" / "_status.json").read_text())
    assert status["ok"] is False and status["stale"] is True
    assert status["last_good_at_utc"] == "2026-11-14T15:00:00Z" and status["checked_at_utc"] == "2026-11-14T15:05:00Z"
    assert "/Users" not in status["error"] and "secret" not in status["error"] and "<path>" in status["error"]
    assert (out / "v1" / "meta.json").read_text() == "{\"old\":1}" and (out / "v1" / "companies" / "AAA.json").exists()
    assert "v1 static copy not refreshed" in capsys.readouterr().err


def test_a_corrupt_last_good_status_still_restores_the_files_and_writes_a_status(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    fake_v1(monkeypatch, {"meta.json": "{\"old\":1}"})
    publish.write_v1(tmp_path / "first", NOW)
    (paths.cache_dir() / publish.LAST_GOOD / publish.STATUS).write_text("{not json")        # damaged record
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: (_ for _ in ()).throw(RuntimeError("boom")))
    out = tmp_path / "second"
    assert publish.write_v1(out, NOW) is False
    assert (out / "v1" / "meta.json").read_text() == "{\"old\":1}"                           # the stale files are there
    status = json.loads((out / "v1" / publish.STATUS).read_text())                          # and the new status replaced the damaged one
    assert status["ok"] is False and status["stale"] is True and status["last_good_at_utc"] is None
    assert status["error"] == "RuntimeError: boom"


def test_a_status_that_cannot_be_written_does_not_stop_the_other_steps(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    fake_v1(monkeypatch, {"meta.json": "{}"})
    publish.write_v1(tmp_path / "first", NOW)
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: (_ for _ in ()).throw(RuntimeError("boom")))
    real = publish.write_atomic
    monkeypatch.setattr(publish, "write_atomic", lambda path, text: (_ for _ in ()).throw(OSError("read-only")) if path.name == publish.STATUS else real(path, text))
    out = tmp_path / "second"
    assert publish.write_v1(out, NOW) is False
    assert (out / "v1" / "meta.json").exists() and "v1 status not written" in capsys.readouterr().err


@pytest.mark.parametrize("message", [
    "cannot open {root}/data/raw/sec/item202_filings.csv: boom",
    "bad file '{root}/a b/c d.csv' here",
    "x {root}/a b/c d.csv end",
    "cannot read /Users/remy/My Docs/secret file.csv and C:\\Users\\r\\Data Science\\y.csv",
    "File \"{root}/app/api/x y.py\", line 3",
    "needs data/raw/sec/item202_filings.csv now",
])
def test_no_path_fragment_reaches_the_public_status_text(message):
    text = publish.error_summary(RuntimeError(message.format(root=ROOT)))
    for fragment in (str(ROOT), "Science", "Data", "remy", "Users", "worktrees", "secret", "My Docs", "item202", "data/raw",
                     "c d", "y.csv", "x y"):
        assert fragment not in text, (fragment, text)
    assert text.startswith("RuntimeError: ") and "<path>" in text
    assert publish.error_summary(RuntimeError("5/6 columns")) == "RuntimeError: 5/6 columns"       # not a path


def test_urls_are_not_turned_into_path_fragments_and_the_summary_survives_a_deleted_cwd(monkeypatch):
    text = publish.error_summary(RuntimeError("GET https://api.example.com/v1/x?token=abc failed, see http://h/p"))
    assert text == "RuntimeError: GET <url> failed, see <url>" and "https:" not in text and "<path>" not in text

    def gone():
        raise FileNotFoundError("cwd was deleted")

    monkeypatch.setattr(os, "getcwd", gone)
    assert publish.error_summary(RuntimeError(f"cannot read {ROOT}/x")) == "RuntimeError: cannot read <path>"
    monkeypatch.setattr(publish, "_error_summary", lambda e: (_ for _ in ()).throw(OSError("anything")))
    assert publish.error_summary(KeyError("k")) == "KeyError"               # never raises, even from inside the except branch


def test_write_v1_returns_even_when_the_error_summary_itself_would_fail(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: (_ for _ in ()).throw(RuntimeError("boom")))
    monkeypatch.setattr(publish, "_error_summary", lambda e: (_ for _ in ()).throw(OSError("anything")))
    assert publish.write_v1(tmp_path / "out", NOW) is False
    assert json.loads((tmp_path / "out" / "v1" / publish.STATUS).read_text())["error"] == "RuntimeError"


def test_a_partly_written_v1_run_leaves_no_tmp_files(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    fake_v1(monkeypatch, {"a.json": "{}", "b.json": "{}"})
    real = publish.write_atomic

    def flaky(path, text):
        if path.name == "b.json":
            path.with_name("b.json.tmp").write_text("half")
            raise OSError("disk full")
        real(path, text)

    monkeypatch.setattr(publish, "write_atomic", flaky)
    out = tmp_path / "out"
    assert publish.write_v1(out, NOW) is False
    assert not list(out.rglob("*.tmp"))


# ======================================================================== 6. the real data, through the router
@pytest.fixture(scope="module")
def client(models):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    if not (PROCESSED / "events.csv").exists():
        pytest.skip("data/processed is missing")
    from fastapi.testclient import TestClient
    from app.api.server import create_app
    return TestClient(create_app(token="x" * 40))


@pytest.fixture(scope="module")
def bodies(client):
    out = {}
    for name in ENDPOINT_MODELS:
        r = client.get(f"/api/v1/{name}")
        assert r.status_code == 200, (name, r.text[:200])
        out[name] = r.content
    return out


@web
@pytest.mark.parametrize("name", list(ENDPOINT_MODELS))
def test_every_endpoint_round_trips_through_its_model(bodies, models, name):
    raw = bodies[name]
    model = getattr(models, ENDPOINT_MODELS[name]).model_validate_json(raw)
    assert json.loads(model.model_dump_json()) == json.loads(raw)
    json.loads(raw, parse_constant=lambda c: pytest.fail(f"non-finite number {c} in {name}"))
    assert model.source == "live"
    assert model.data_as_of is not None and model.generated_at_utc.endswith("Z")


@web
def test_a_company_round_trips_for_every_ticker_kind(client, models):
    for ticker in ("AAPL", "CSCO", "GOOGL", "ARM"):         # ARM: no 8-K history, so no past events
        r = client.get(f"/api/v1/companies/{ticker}")
        assert r.status_code == 200, ticker
        m = models.CompanyPayload.model_validate_json(r.content)
        assert json.loads(m.model_dump_json()) == r.json()
        assert m.ticker == ticker and m.company and m.data_as_of is not None
        assert len(m.price_paths.days) == 26
        assert all(len(p.closes) == 26 for p in m.price_paths.paths)
        assert len(m.price_paths.paths) == min(8, m.n_events) and len(m.events) == m.n_events


@web
def test_company_price_paths_are_the_eight_newest_events_indexed_to_100(client, models):
    m = models.CompanyPayload.model_validate_json(client.get("/api/v1/companies/AAPL").content)
    assert len(m.price_paths.paths) == 8
    assert [p.reaction_day for p in m.price_paths.paths] == [e.reaction_day for e in m.events[:8]]
    assert [e.report_date for e in m.events] == sorted((e.report_date for e in m.events), reverse=True)
    i = m.price_paths.days.index(-1)
    assert all(p.closes[i] == 100.0 for p in m.price_paths.paths)
    e, p = m.events[0], m.price_paths.paths[0]
    assert p.closes[m.price_paths.days.index(0)] / 100 - 1 == pytest.approx(e.move, abs=0.01)   # the label's move


@web
def test_unknown_or_malformed_ticker_is_404_with_a_detail_body_and_never_touches_the_filesystem(client):
    for bad in ("NOPE", "nope", "AAPL%00", "..%2F..%2Fetc%2Fpasswd", "A" * 300, "AAPL.csv", "%2e%2e"):
        r = client.get(f"/api/v1/companies/{bad}")
        assert r.status_code == 404, bad
        assert set(r.json()) == {"detail"} and isinstance(r.json()["detail"], str)
    assert client.get("/api/v1/companies/aapl").status_code == 200       # case-insensitive


@web
def test_companies_lists_the_whole_universe_with_names_and_flags(bodies, models):
    m = models.CompaniesPayload.model_validate_json(bodies["companies"])
    uni = pd.read_csv(sources.CONFIG / "universe.csv")
    assert [c.ticker for c in m.companies] == sorted(uni["ticker"])
    assert {c.ticker: c.company for c in m.companies} == dict(zip(uni["ticker"], uni["company"]))
    assert {c.ticker: c.tech for c in m.companies} == dict(zip(uni["ticker"], uni["in_ndxt_2026_05_01"].fillna(0).astype(bool)))
    assert next(c for c in m.companies if c.ticker == "ARM").n_events == 0
    assert next(c for c in m.companies if c.ticker == "CSCO").in_live_window
    assert len(m.clusters) == 4


@web
def test_the_cisco_case_in_the_real_payload(bodies, models):
    lv = models.LivePayload.model_validate_json(bodies["live"])
    csco = next(r for r in lv.reports if r.ticker == "CSCO")
    assert csco.reaction_day_expected == date(2026, 11, 12)
    assert csco.reaction_day_filed == date(2026, 11, 13) and csco.reaction_day == date(2026, 11, 13)
    assert csco.filing_accepted_utc == "2026-11-12T21:06:24Z"
    assert csco.realized_basis == "filing" and csco.status == "scored" and csco.confirmed and csco.basis_note is None
    assert csco.realized == pytest.approx(0.0624, abs=0.002)            # 102.01 -> 95.64, not V0's 1.2 %
    assert "CISCO" in csco.company.upper()
    assert lv.provisional is True and lv.warnings == []


@web
def test_the_cisco_report_carries_the_data_for_the_break(bodies, models):
    lv = models.LivePayload.model_validate_json(bodies["live"])
    csco = next(r for r in lv.reports if r.ticker == "CSCO")
    assert csco.results_day == date(2026, 11, 12) and csco.results_session == "after_close"
    assert csco.reaction_day == date(2026, 11, 13)
    by_day = {x.day: x for x in csco.price_path}
    assert by_day[-1].date == date(2026, 11, 12) and by_day[-1].close == 100.0     # the last close before the report
    assert by_day[0].date == date(2026, 11, 13)
    assert by_day[0].close == pytest.approx(93.76, abs=0.01)                         # 102.01 -> 95.64
    assert by_day[0].close == pytest.approx(100 * 95.64 / 102.01, abs=0.01)
    assert min(by_day) == -20 and csco.sigma20 == pytest.approx(0.0275, abs=0.0001)


@web
def test_every_live_reports_path_sigma_and_results_day_agree_with_their_sources(bodies, models, cal):
    from zoneinfo import ZoneInfo
    from src.live import sigma20_asof
    lv = models.LivePayload.model_validate_json(bodies["live"])
    last_bar = models.Meta.model_validate_json(bodies["meta"]).data_through
    closes = data.Closes()
    assert lv.reports
    for r in lv.reports:
        # results day and session: the New York day and part of day of the filing, and only with a filing
        assert (r.results_day is None) == (r.results_session is None) == (r.reaction_day_filed is None), r.ticker
        if r.filing_accepted_utc:
            ts = pd.Timestamp(r.filing_accepted_utc).tz_convert(ZoneInfo("America/New_York"))
            assert r.results_day == ts.date() and r.results_session == cal.session_of(ts.to_pydatetime())[0], r.ticker
            assert r.reaction_day_filed == cal.reaction_day(ts.to_pydatetime()), r.ticker
        # sigma20: the project's own function over the price files, as of the last close the prediction saw
        if r.sigma20 is not None:
            assert 0 < r.sigma20 < 0.2, r.ticker
            assert r.sigma20 == pytest.approx(sigma20_asof(r.ticker, r.asof_close_date)[0], abs=1e-4), r.ticker
        # sigma20 on the close before the report: the project's other function agrees when that bar is there
        pre = cal.pre_close_day(r.reaction_day)
        bars = closes.get(r.ticker)
        want, used = sigma20_asof(r.ticker, pre)
        if used == pre and want == want:
            assert r.sigma20_preclose == pytest.approx(want, abs=1e-6), r.ticker
        else:
            assert r.sigma20_preclose is None, r.ticker
        assert pd.Timestamp(pre) in bars.index or r.sigma20_preclose is None
        # the price path: contiguous days from -20, real sessions, indexed to the day -1 close, nothing past the last bar
        if r.price_path is None:
            continue
        p = r.price_path
        assert [x.day for x in p] == list(range(-20, -20 + len(p))) and p[-1].day <= 3 and p[-1].day >= -1, r.ticker
        assert [x.date for x in p] == [cal.offset(r.reaction_day, x.day) for x in p], r.ticker
        assert p[-1].date <= max(last_bar, closes.get(r.ticker).index.max().date()), r.ticker
        s = closes.get(r.ticker)
        base = float(s[pd.Timestamp(cal.pre_close_day(r.reaction_day))])
        assert next(x for x in p if x.day == -1).close == 100.0
        for x in p:
            bar = s.get(pd.Timestamp(x.date))
            assert x.close == (None if bar is None or pd.isna(bar) else pytest.approx(100 * float(bar) / base, abs=1e-3)), (r.ticker, x.day)
        if r.status == "scored":
            day0 = next(x for x in p if x.day == 0).close
            assert abs(day0 / 100 - 1) == pytest.approx(r.realized, abs=1e-3), r.ticker        # the gap the chart draws is the score


@web
def test_filings_accepted_after_the_build_time_add_only_their_own_warning(tmp_path, monkeypatch):
    # The daily SEC job keeps appending ordinary 8-Ks. Whatever the real list holds after NOW, a copy with more
    # rows appended for later days changes the future warning's count and nothing else in the payload.
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    real = pd.read_csv(REAL_FILINGS, dtype=str)
    base = live.build_live(NOW)
    later = [real[real["tickers"].eq(t)].iloc[-1].copy() for t in ("AAPL", "MSFT", "NVDA", "ZS")]
    for i, (row, when) in enumerate(zip(later, ("2026-11-16T21:05:11Z", "2026-11-17T12:01:00Z", "2026-12-02T21:00:00Z", "2027-01-15T13:30:00Z"))):
        row["accession"], row["acceptance_utc"] = f"9999999999-27-{i:06d}", when
    grown = tmp_path / "grown.csv"
    pd.concat([real, pd.DataFrame(later)], ignore_index=True).to_csv(grown, index=False)
    monkeypatch.setattr(live, "SEC_FILINGS", grown)
    more = live.build_live(NOW)
    ahead = int((pd.to_datetime(real["acceptance_utc"], utc=True) > pd.Timestamp(NOW)).sum())
    assert [w for w in more.warnings if "dated after the build time" in w] == [f"{ahead + 4} SEC filing rows are dated after the build time and were ignored."]
    assert skipped_row_warnings(more) == skipped_row_warnings(base) == []
    assert more.model_dump(exclude={"generated_at_utc", "warnings"}) == base.model_dump(exclude={"generated_at_utc", "warnings"})


@web
def test_a_future_dated_filing_row_is_ignored_with_a_warning_by_the_live_build(tmp_path, monkeypatch):
    monkeypatch.setenv("EARNINGS_CACHE_DIR", str(tmp_path / "cache"))
    real = pd.read_csv(REAL_FILINGS, dtype=str)
    acc = real.loc[real["tickers"].str.split(r"[\s,;]+").apply(lambda t: "CSCO" in t)
                   & real["acceptance_utc"].eq("2026-11-12T21:06:24Z"), "accession"]
    assert len(acc) == 1
    # Cisco's filing now says it was accepted on 2026-11-15, after NOW: inside the window and after the lock.
    monkeypatch.setattr(live, "SEC_FILINGS", filings_with(tmp_path / "f.csv", future=acc, when="2026-11-15T21:00:00Z"))
    lv = live.build_live(NOW)
    csco = next(r for r in lv.reports if r.ticker == "CSCO")
    assert csco.reaction_day_filed is None and csco.confirmed is False and csco.realized_basis == "calendar"
    assert csco.results_day is None and csco.results_session is None
    ahead = int((pd.to_datetime(pd.read_csv(live.SEC_FILINGS)["acceptance_utc"], utc=True) > pd.Timestamp(NOW)).sum())
    assert ahead >= 1
    assert any(w.startswith(f"{ahead} SEC filing rows are dated after the build time") for w in lv.warnings)
    monkeypatch.setattr(live, "SEC_FILINGS", REAL_FILINGS)
    normal = next(r for r in live.build_live(NOW).reports if r.ticker == "CSCO")                # the real list still confirms it
    assert normal.reaction_day_filed == date(2026, 11, 13) and normal.results_day == date(2026, 11, 12)


@web
def test_calendar_basis_reports_are_flagged_and_say_why(bodies, models):
    lv = models.LivePayload.model_validate_json(bodies["live"])
    by = {r.ticker: r for r in lv.reports}
    for t, note in (("ARM", live.FOREIGN_FILER), ("NBIS", live.NO_8K_HISTORY)):   # NBIS is not a documented 6-K filer
        assert by[t].realized_basis == "calendar" and by[t].confirmed is False
        assert by[t].basis_note == note and by[t].status == "scored"                # still scored
    assert all(r.confirmed == (r.realized_basis == "filing") for r in lv.reports)
    assert all((r.basis_note is None) == r.confirmed for r in lv.reports)
    scored = [r for r in lv.reports if r.status == "scored"]
    assert lv.scoreboard.own["B0"].n_unconfirmed == sum(not r.confirmed for r in scored if r.predictions["B0"] is not None)
    in_common = [r for r in scored if r.implied is not None and all(v is not None for v in r.predictions.values())]
    assert len(in_common) == lv.scoreboard.common.n
    assert lv.scoreboard.common.n_unconfirmed == sum(not r.confirmed for r in in_common) >= 1     # NBIS; ARM has no v0


@web
def test_live_payload_is_consistent_with_itself(bodies, models):
    lv = models.LivePayload.model_validate_json(bodies["live"])
    keys = lv.scoreboard.keys
    assert keys[-1] == "implied" and set(keys) == set(lv.reports[0].predictions) | {"implied"}
    again = live.scoreboard([r.model_dump(mode="json") for r in lv.reports], keys[:-1])
    assert lv.scoreboard.common.n == again["common"]["n"]
    assert lv.scoreboard.common.mae["B0"] == pytest.approx(again["common"]["mae"]["B0"])
    if lv.running_error:
        assert lv.running_error[-1].n == lv.scoreboard.common.n
        assert lv.running_error[-1].mae["implied"] == pytest.approx(lv.scoreboard.common.mae["implied"])
    assert [r.report_date for r in lv.reports] == sorted((r.report_date for r in lv.reports), reverse=True)
    assert all(r.reaction_day == (r.reaction_day_filed or r.reaction_day_expected) for r in lv.reports)
    assert all((r.realized_basis == "filing") == (r.reaction_day_filed is not None) for r in lv.reports)
    meta = models.Meta.model_validate_json(bodies["meta"])
    assert lv.data_as_of >= meta.data_through                            # the newest input is at least the last bar


@web
def test_meta_names_the_predictors_in_plain_words(bodies, models):
    m = models.Meta.model_validate_json(bodies["meta"])
    by_key = {x.key: x for x in m.models}
    assert list(by_key) == ["B0", "v0", "implied"]
    assert "typical past earnings-day move" in by_key["B0"].description
    assert by_key["v0"].frozen_on == date(2026, 11, 4) and by_key["implied"].frozen_on is None
    assert "priced into options" in by_key["implied"].description
    assert m.live_window.start == date(2026, 11, 4) and m.live_window.end == date(2026, 12, 11)


def test_the_live_window_lists_its_session_dates_from_the_trading_calendar(cal):
    w = live.live_window(cal, date(2026, 11, 14))
    days = [date.fromisoformat(d) for d in w["session_dates"]]
    assert w["sessions"] == len(days) == 27                              # Nov 4 to Dec 11, 2026
    assert days == sorted(set(days)) and days[0] == date(2026, 11, 4) and days[-1] == date(2026, 12, 11)
    assert date(2026, 11, 26) not in days and date(2026, 11, 27) in days     # Thanksgiving is closed, the Friday is open
    assert all(d.weekday() < 5 for d in days)
    assert w["sessions_done"] == sum(d < date(2026, 11, 14) for d in days) == 8


@web
def test_meta_carries_the_session_list_and_it_agrees_with_the_count(bodies, models):
    w = models.Meta.model_validate_json(bodies["meta"]).live_window
    assert w.sessions == len(w.session_dates) == 27
    assert w.session_dates[0] == w.start and w.session_dates[-1] == w.end
    assert date(2026, 11, 26) not in w.session_dates and date(2026, 11, 27) in w.session_dates


@web
def test_data_as_of_is_the_last_trading_session_as_a_new_york_date_in_every_payload(bodies, client, models):
    meta = models.Meta.model_validate_json(bodies["meta"])
    last_bar = meta.data_through
    surf = models.SurfacePayload.model_validate_json(bodies["surface"])
    ev = json.loads(bodies["events"])
    val = models.ValidationPayload.model_validate_json(bodies["validation"])
    health = models.HealthPayload.model_validate_json(bodies["health"])
    live_ = models.LivePayload.model_validate_json(bodies["live"])
    assert meta.data_as_of == last_bar and health.data_as_of == last_bar
    assert live_.data_as_of >= last_bar
    newest = datetime.fromisoformat(surf.meta.newest_snapshot_utc.replace("Z", "+00:00"))
    covered = newest.astimezone(ZoneInfo("America/New_York")).date()     # an evening snapshot is that New York day, not the next UTC date
    # Cboe answered 403 from Nov 19 to Dec 5: the price bars went on but no option snapshot did, so later columns are empty
    assert surf.data_as_of == max(d for d in surf.meta.sessions if d <= covered)
    assert surf.data_as_of <= covered and surf.data_as_of <= surf.meta.sessions[-1]
    events = sources.event_table()[0]
    assert ev["data_as_of"] == events["reaction_day"].max()
    assert val.data_as_of == date.fromisoformat(events[events["split"] == "val"]["reaction_day"].max())
    assert val.data_as_of < date(2024, 1, 1)                          # the validation split ends in 2023
    assert models.CompaniesPayload.model_validate_json(bodies["companies"]).data_as_of >= last_bar - __import__("datetime").timedelta(days=7)
    for name in ("Meta", "LivePayload", "SurfacePayload", "HealthPayload", "EventsPayload", "ValidationPayload"):
        assert "New York" in getattr(models, name).model_fields["data_as_of"].description, name


@web
def test_paired_t_tests_carry_a_95_percent_interval_and_other_tests_do_not(bodies, models):
    v = models.ValidationPayload.model_validate_json(bodies["validation"])
    paired = [t for t in v.tests if "paired t-test" in t.test]
    assert paired and len(paired) < len(v.tests)
    for t in paired:
        if t.ci95_low is None:
            assert t.ci95_high is None
            continue
        assert t.ci95_low < t.mean_diff < t.ci95_high
        assert (t.ci95_low > 0 or t.ci95_high < 0) == (t.p_value < 0.05)          # excludes zero exactly when p < 0.05
        half = (t.ci95_high - t.ci95_low) / 2
        assert half == pytest.approx(abs(t.mean_diff) / abs(__import__("scipy.stats", fromlist=["t"]).t.isf(t.p_value / 2, t.n - 1))
                                     * __import__("scipy.stats", fromlist=["t"]).t.ppf(0.975, t.n - 1), rel=1e-6)
    assert any(t.ci95_low is not None for t in paired)
    assert all(t.ci95_low is None and t.ci95_high is None for t in v.tests if "paired t-test" not in t.test)


@web
def test_price_paths_carry_the_sigma20_of_their_event(client, models):
    m = models.CompanyPayload.model_validate_json(client.get("/api/v1/companies/AAPL").content)
    assert [p.sigma20 for p in m.price_paths.paths] == [e.sigma20 for e in m.events[:8]]
    assert all(p.sigma20 is not None and 0 < p.sigma20 < 0.2 for p in m.price_paths.paths)


@web
def test_surface_grid_shape_and_null_reasons(bodies, models):
    s = models.SurfacePayload.model_validate_json(bodies["surface"])
    n = len(s.meta.sessions)
    assert n > 0 and len(s.tickers) == len(sources.universe())
    for t in s.tickers:
        for field in (t.h_norm, t.h_raw, t.dte, t.expiry, t.iv30, t.quality, t.snapshot, t.null_reason):
            assert len(field) == n
        for i in range(n):
            if t.h_norm[i] is None:
                assert t.null_reason[i] and t.quality[i] is None          # nothing interpolated: a null says why
            else:
                assert t.quality[i] in ("quotes", "theo") and t.dte[i] >= 1 and t.null_reason[i] is None
                assert t.h_norm[i] == pytest.approx(t.h_raw[i] / t.dte[i] ** 0.5, abs=2e-6)
    assert s.meta.cells["total"] == len(s.tickers) * n
    groups = [t.group for t in s.tickers]
    assert groups == sorted(groups, key=["reported", "soon", "rest"].index)           # the grid's ordering
    assert s.data_as_of == max(d for d in s.meta.sessions if d <= datetime.fromisoformat(s.meta.newest_snapshot_utc.replace("Z", "+00:00")).astimezone(ZoneInfo("America/New_York")).date())     # the newest session a snapshot reaches, a NY date
    for t in s.tickers:
        if t.group == "rest":
            assert t.report_date is None and t.report_session_index is None and t.last_pre_session_index is None
        if t.report_session_index is not None:
            assert s.meta.sessions[t.report_session_index] == t.report_date
        if t.last_pre_session_index is not None:
            assert s.meta.sessions[t.last_pre_session_index] == t.last_pre_session
        if t.group == "reported":
            assert t.last_pre_session_index is not None
    assert any(t.report_session_index is not None for t in s.tickers)


@web
def test_surface_groups_mean_what_they_say_about_the_reaction_session_and_the_grids_last_column(bodies, models):
    s = models.SurfacePayload.model_validate_json(bodies["surface"])
    sessions = list(s.meta.sessions)
    for t in s.tickers:
        if t.group == "reported":
            assert t.report_date is not None and t.reaction_day <= sessions[-1]            # it has happened as far as the grid knows
            assert t.reaction_session_index == (sessions.index(t.reaction_day) if t.reaction_day in sessions else None)
        elif t.group == "soon":
            assert t.reaction_day is not None and t.reaction_day > sessions[-1] and t.reaction_session_index is None
        else:
            assert t.report_date is None and t.report_session_index is None and t.reaction_session_index is None
    assert any(t.group == "reported" for t in s.tickers)
    if not any(t.group == "soon" for t in s.tickers):               # every report in the data has already happened
        assert all(t.reaction_day is None or t.reaction_day <= sessions[-1] for t in s.tickers)


@web
def test_a_cache_grid_that_passes_the_shape_check_but_not_the_model_is_rebuilt_not_a_503(tmp_path, monkeypatch, models):
    import hashlib
    good = tiny_grid()
    bad = tiny_grid()
    bad["tickers"][0]["expiry"] = ["not-a-date"]                   # right type for the shape check, wrong for the model
    bad["meta"]["sessions"] = ["2026-13-45"]                       # a string, but not a date
    bad["tickers"][0]["h_norm"] = [None]
    monkeypatch.setattr(surface, "build_grid", lambda now_utc=None: good)
    monkeypatch.setattr(surface, "fingerprint", lambda now_utc=None: ("a",))
    key = hashlib.sha256(json.dumps(("a",), default=str).encode()).hexdigest()
    (tmp_path / "surface-grid.json").write_text(json.dumps({"key": key, "grid": bad}))
    assert surface.well_formed({"key": key, "grid": bad}, key)
    payload = surface.build_surface(cache_folder=tmp_path)
    assert isinstance(payload, models.SurfacePayload) and payload.tickers[0].ticker == "AAA"
    assert json.loads((tmp_path / "surface-grid.json").read_text())["grid"] == good       # the cache was overwritten


@web
def test_a_broken_v1_package_leaves_the_v0_api_running(monkeypatch):
    from fastapi.testclient import TestClient
    from app.api.server import create_app
    monkeypatch.setitem(sys.modules, "app.api.v1.router", None)              # `from .v1.router import ...` now fails
    c = TestClient(create_app(token="x" * 40))
    assert c.get("/api/snapshot").status_code == 200
    assert c.get("/api/health").json()["ok"] is True and c.get("/api/jobs").status_code == 200
    assert c.get("/api/v1/meta").status_code == 404                          # only v1 is missing
    assert c.post("/api/jobs/nope/runs", headers={"Authorization": "Bearer " + "x" * 40}).status_code == 404


@web
def test_the_server_module_does_not_import_v1_at_import_time():
    code = "import sys\nsys.modules['app.api.v1.router'] = None\nimport app.api.server as s\nassert s.app is not None\n"
    r = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr[-600:]
    assert "API v1 is unavailable" in r.stderr                              # logged, not raised


@web
def test_a_surface_served_from_cache_is_restamped_but_keeps_its_data_date(models):
    from app.api.v1 import router
    one = router.render(models.SurfacePayload.model_construct(generated_at_utc="2026-11-14T10:00:00Z", source="live",
                                                              data_as_of=date(2026, 11, 13), meta=None, tickers=[]))
    two = router.restamp(one)
    assert two.model.generated_at_utc != "2026-11-14T10:00:00Z" and two.model.data_as_of == date(2026, 11, 13)
    assert json.loads(two.body)["generated_at_utc"] == two.model.generated_at_utc


@web
def test_a_failing_build_is_a_503_with_a_detail_body_and_no_internal_details(monkeypatch):
    from fastapi.testclient import TestClient
    from app.api.server import create_app

    def boom(*a, **k):
        raise RuntimeError("secret path /Users/x/file")

    monkeypatch.setattr(live, "build_live", boom)
    c = TestClient(create_app(token="x" * 40))
    resp = c.get("/api/v1/live")
    assert resp.status_code == 503 and resp.json() == {"detail": "data temporarily unavailable"}
    assert "secret" not in resp.text and "/Users" not in resp.text


# ======================================================================== 7. no test-split model output
@web
def test_events_carry_descriptive_moves_for_every_split_and_nothing_model_derived(bodies):
    raw = json.loads(bodies["events"])
    assert set(raw) == {"generated_at_utc", "source", "data_as_of", "tickers", "n", "date", "ticker_index", "abs_move",
                        "tech", "split", "session", "unmeasured"}
    n = raw["n"]
    assert all(len(raw[k]) == n for k in ("date", "ticker_index", "abs_move", "tech", "split", "session"))
    assert set(raw["split"]) == {"train", "val", "test"}
    assert max(raw["ticker_index"]) < len(raw["tickers"])
    ev = pd.read_csv(PROCESSED / "events.csv", usecols=["release_date_et"])
    assert n + raw["unmeasured"] == len(ev)
    for d, s in zip(raw["date"], raw["split"]):                        # train <= 2021, val <= 2023, test after
        assert s == ("train" if d <= "2021-12-31" else "val" if d <= "2023-12-31" else "test")
    text = json.dumps({k: v for k, v in raw.items() if k != "tickers"}).lower()
    for word in ("predict", "error", "mae", "model", "b0", "v0", "implied"):
        assert word not in text, word


@web
def test_validation_scores_the_validation_split_only(bodies, models):
    v = models.ValidationPayload.model_validate_json(bodies["validation"])
    assert "test set is never read" in v.split
    assert v.per_report_predictions_available is False
    assert len(v.regression) > 1 and len(v.classification) > 1 and v.tests
    dates = pd.read_csv(PROCESSED / "events.csv", usecols=["release_date_et"])["release_date_et"]
    assert max(r.n for r in v.regression) <= int(((dates >= "2022-01-01") & (dates <= "2023-12-31")).sum())
    assert all(not name.startswith("test") for name in (f.name for f in v.figures))
    assert "test_results" not in bodies["validation"].decode()


@web
def test_no_v1_payload_contains_local_paths_urls_or_secrets(bodies, client):
    texts = [b.decode().lower() for b in bodies.values()] + [client.get("/api/v1/companies/AAPL").text.lower()]
    for text in texts:
        for needle in ("/users/", "/home/", "http://", "https://", "apikey", "api_key", "app_run_token"):
            assert needle not in text, needle


# ======================================================================== 8. the contract
@web
def test_openapi_json_is_current():
    from app.api.v1 import schema
    assert schema.PATH.exists(), "run python -m app.api.v1.schema"
    assert schema.PATH.read_text(encoding="utf-8") == schema.render(), "stale: run python -m app.api.v1.schema"


@web
def test_openapi_describes_every_endpoint_the_errors_and_nullability_exactly():
    from app.api.v1 import schema
    doc = schema.build_openapi()
    assert set(doc["paths"]) == {f"/api/v1/{p}" for p in
                                 ("meta", "live", "companies", "companies/{ticker}", "events", "validation", "report", "surface",
                                  "health")}
    ids = {op["operationId"] for p in doc["paths"].values() for op in p.values()}
    assert ids == {"getMeta", "getLive", "getCompanies", "getCompany", "getEvents", "getValidation", "getReport", "getSurface",
                   "getHealth"}
    schemas = doc["components"]["schemas"]
    err = {"$ref": "#/components/schemas/ErrorBody"}
    for path, op in ((p, o["get"]) for p, o in doc["paths"].items()):
        assert op["responses"]["503"]["content"]["application/json"]["schema"] == err, path
    company = doc["paths"]["/api/v1/companies/{ticker}"]["get"]["responses"]
    assert company["404"]["content"]["application/json"]["schema"] == err
    assert schemas["ErrorBody"]["required"] == ["detail"] and schemas["ErrorBody"]["properties"]["detail"]["type"] == "string"
    report = schemas["LiveReport"]
    assert set(report["required"]) == set(report["properties"])            # nothing optional: every field is always there
    assert {"type": "null"} in report["properties"]["reaction_day_filed"]["anyOf"]
    assert {"type": "null"} in report["properties"]["basis_note"]["anyOf"]
    assert report["properties"]["confirmed"]["type"] == "boolean"
    assert not any({"type": "null"} in report["properties"][k].get("anyOf", []) for k in
                   ("ticker", "report_date", "reaction_day", "realized_basis", "status", "confirmed"))
    assert "fraction" in report["properties"]["realized"]["description"]
    for name in ("price_path", "sigma20", "sigma20_preclose", "results_day", "results_session"):             # always present, null when unknown
        assert name in report["required"] and {"type": "null"} in report["properties"][name]["anyOf"], name
    assert "models saw" in report["properties"]["sigma20"]["description"]                 # each says which one it is
    assert "sigma20_preclose" in report["properties"]["sigma20"]["description"]
    assert "last close before the report" in report["properties"]["sigma20_preclose"]["description"]
    assert "sigma20" in report["properties"]["sigma20_preclose"]["description"]
    point = schemas["LivePricePoint"]
    assert set(point["required"]) == {"day", "date", "close"} and point["properties"]["day"]["type"] == "integer"
    assert {"type": "null"} in point["properties"]["close"]["anyOf"]
    assert not any({"type": "null"} in point["properties"][k].get("anyOf", []) for k in ("day", "date"))
    assert "provisional" in schemas["LivePayload"]["required"]
    for name in ("Meta", "LivePayload", "CompaniesPayload", "CompanyPayload", "EventsPayload", "ValidationPayload",
                 "SurfacePayload", "HealthPayload"):
        assert {"generated_at_utc", "data_as_of"} <= set(schemas[name]["required"]), name


# ======================================================================== 9. the static copy and V0
@pytest.fixture(scope="module")
def published(tmp_path_factory, client):
    out = tmp_path_factory.mktemp("site")
    publish.publish(out)
    return out


@web
def test_publish_writes_every_v1_payload_a_status_and_leaves_v0_as_it_was(published, models):
    v1 = published / "v1"
    names = set(ENDPOINT_MODELS)
    assert {p.stem for p in v1.glob("*.json")} == names | {"_status"}
    uni = pd.read_csv(sources.CONFIG / "universe.csv")
    assert {p.stem for p in (v1 / "companies").glob("*.json")} == set(uni["ticker"])
    assert not list(published.rglob("*.tmp"))
    for name, cls in ENDPOINT_MODELS.items():
        m = getattr(models, cls).model_validate_json((v1 / f"{name}.json").read_text())
        assert m.source == "static", name
    c = models.CompanyPayload.model_validate_json((v1 / "companies" / "CSCO.json").read_text())
    assert c.source == "static" and c.ticker == "CSCO"
    csco = next(r for r in models.LivePayload.model_validate_json((v1 / "live.json").read_text()).reports if r.ticker == "CSCO")
    assert csco.results_day == date(2026, 11, 12) and csco.price_path[0].day == -20      # the static copy carries the new fields
    status = json.loads((v1 / "_status.json").read_text())
    assert status["ok"] is True and status["stale"] is False and status["error"] is None
    # V0 files: written as before
    assert (published / "snapshot.json").exists() and (published / "jobs.json").exists()
    snap = json.loads((published / "snapshot.json").read_text())
    assert snap["source"] == "static" and snap["runs_enabled"] is False and set(snap) >= {"meta", "live", "results", "health"}


@web
def test_v0_snapshot_endpoint_keeps_its_shape(client):
    r = client.get("/api/snapshot")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"meta", "live", "results", "health", "source", "runs_enabled"}
    assert body["source"] == "live"
    assert set(body["live"]) == {"window", "models", "score", "events", "upcoming"}
    assert set(body["live"]["window"]) == {"start", "end", "today", "sessions", "sessions_done"}
    assert set(body["results"]) == {"split", "regression", "classification", "tests", "class_balance", "selected", "figures"}
    assert set(body["health"]) == {"events", "prices", "alpha_vantage", "snapshots", "jobs", "processed", "provenance"}
    assert body["live"]["events"] and set(body["live"]["events"][0]) >= {"ticker", "realized", "status", "predictions", "implied"}
    assert client.get("/api/health").json()["ok"] is True
    assert client.get("/api/jobs").status_code == 200
    assert client.post("/api/auth").status_code in (401, 403)           # the runs endpoints still need the token


# ---------------------------------------------------------------------------------------------- provenance
def _ledger_by_file(dataset: str) -> dict[str, int]:
    """The newest ledger row of each file of a dataset, computed with the csv module (not the code under test)."""
    import csv
    newest: dict[str, tuple[str, int]] = {}
    with open(data.PROVENANCE, newline="") as f:
        for row in csv.DictReader(f):
            if row["dataset"] != dataset or not row["rows"]:
                continue
            at = row["retrieved_at_utc"]
            if row["path"] not in newest or at >= newest[row["path"]][0]:
                newest[row["path"]] = (at, int(float(row["rows"])))
    return {path: rows for path, (_, rows) in newest.items()}


@web
def test_provenance_sums_a_dataset_over_its_files_not_the_last_file_written(bodies):
    health = json.loads(bodies["health"])
    by_name = {p["dataset"]: p for p in health["provenance"]}
    for dataset in ("prices_tiingo", "av_earnings", "prices_cboe"):
        per_file = _ledger_by_file(dataset)
        assert len(per_file) > 1                                    # a dataset pulled file by file
        assert by_name[dataset]["files"] == len(per_file)
        assert by_name[dataset]["rows"] == sum(per_file.values())
    # The old reading was the last row written: one file's length. It is not the dataset's.
    last = data.read_csv(data.PROVENANCE).sort_values("retrieved_at_utc").drop_duplicates("dataset", keep="last").set_index("dataset")
    assert int(last.loc["prices_tiingo", "rows"]) != by_name["prices_tiingo"]["rows"]
    assert int(last.loc["av_earnings", "rows"]) != by_name["av_earnings"]["rows"]
    # A single-file dataset is its one file.
    assert by_name["sec_item202_filings"]["files"] == 1
    assert by_name["universe"]["files"] == 1
    assert [p["retrieved_at_utc"] for p in health["provenance"]] == sorted((p["retrieved_at_utc"] for p in health["provenance"]), reverse=True)


def test_provenance_takes_the_newest_row_of_each_path_and_leaves_a_missing_count_null(tmp_path):
    ledger = tmp_path / "_provenance.csv"
    ledger.write_text(
        "retrieved_at_utc,dataset,source,rows,path,notes\n"
        "2026-11-01T00:00:00Z,prices,Src,10,a.csv,\n"
        "2026-11-02T00:00:00Z,prices,Src,20,b.csv,\n"
        "2026-11-03T00:00:00Z,prices,Src,15,a.csv,refreshed\n"      # a.csv pulled again: 15 replaces 10
        "2026-11-02T00:00:00Z,single,One,7,one.csv,\n"
        "2026-11-04T00:00:00Z,nocount,Src,,x.csv,\n"
        "2026-11-04T00:00:00Z,nopath,Src,5,,\n")
    got = {p["dataset"]: p for p in sources.provenance(ledger)}
    assert got["prices"] == {"dataset": "prices", "retrieved_at_utc": "2026-11-03T00:00:00Z", "source": "Src", "files": 2, "rows": 35}
    assert got["single"]["files"] == 1 and got["single"]["rows"] == 7
    assert got["nocount"]["rows"] is None and got["nocount"]["files"] == 1
    assert got["nopath"]["files"] == 1 and got["nopath"]["rows"] == 5
    assert sources.provenance(tmp_path / "missing.csv") == []


def test_v0_health_provenance_is_unchanged():
    latest = {r["dataset"]: r for r in data.health_section()["provenance"]}
    assert set(next(iter(latest.values()))) == {"dataset", "retrieved_at_utc", "source", "rows"}   # no `files`: V0 keeps its shape


@web
def test_health_says_how_many_events_the_timing_agreement_is_out_of(bodies):
    summary = json.loads((PROCESSED / "events_summary.json").read_text())
    assert json.loads(bodies["health"])["events"]["timing_checked"] == summary["timing_checked"] == 6723
    assert sources.events_timing_checked(Path("/nonexistent")) is None


# ------------------------------------------------------------------------------------ report
@web
def test_report_serves_validation_and_the_final_test_run_from_the_tables(bodies, models):
    import pandas as pd
    r = models.ReportPayload.model_validate_json(bodies["report"])
    tables = ROOT / "reports" / "tables"
    test_csv = pd.read_csv(tables / "test_results.csv")
    assert r.splits.validation.years == "2022-2023" and r.splits.test is not None and r.splits.test.years == "2024-2026"
    assert r.splits.test.n == int(test_csv.loc[test_csv["model"] == "b0", "n"].iloc[0])
    got = {x.model: x.mae for x in r.splits.test.regression}
    assert got == pytest.approx(dict(zip(test_csv["model"], test_csv["mae"])))
    log = pd.read_csv(tables / "test_run_log.csv")
    assert r.run is not None and r.run.run_at_utc == log["run_at_utc"].iloc[-1]
    assert r.run.best_regression == r.selected.best_regression          # chosen on validation, never on test
    assert [x.model for x in r.splits.test.regression if x.frozen_for_live_test] == ["linear_v0"]
    t = next(x for x in r.splits.test.tests if x.comparison.startswith("linear_v0 vs b0"))
    assert t.ci95_low is not None and t.ci95_low < t.mean_diff < t.ci95_high and t.df == t.n - 1
    assert any(g.selected for g in r.grid) and all(isinstance(g.params, dict) for g in r.grid)
    assert sum(e.chosen for e in r.kmeans.elbow) == 1
    assert sum(c.n_companies for c in r.kmeans.clusters) == len(r.kmeans.companies)
    assert {f.feature for f in r.feature_sets if f.in_v0} <= {f.feature for f in r.feature_sets if f.in_full}
    assert r.data_as_of is not None and r.data_as_of >= date(2024, 1, 1)


@web
def test_report_before_the_final_run_has_no_test_split(tmp_path):
    import shutil
    from app.api.v1 import tables as tb
    src = ROOT / "reports" / "tables"
    for p in src.iterdir():
        if p.is_file() and not p.name.startswith("test_"):
            shutil.copy(p, tmp_path / p.name)
    r = tb.build_report(tables_dir=tmp_path, events=sources.event_table()[0])
    assert r.splits.test is None and r.run is None and r.splits.validation.n > 0
    assert r.data_as_of is not None and r.data_as_of < date(2024, 1, 1)
