"""API v1: `upcoming[].expected_release_passed` and the whole calendar instead of its first 40 rows.

The logic tests use hand-made rows, a fixed build time and a synthetic trading calendar; they need only
pandas, so CI runs them. The last two build the real payload and check the contract; they skip when
FastAPI/pydantic are missing (CI installs requirements.txt without them). No network, no job, no write to
the repository; the persistent cache is redirected to a temporary folder.
"""
from __future__ import annotations

import importlib.util
import sys
from datetime import date, datetime, timedelta, timezone

import pytest

import src.live as project_live
from app.api import data
from app.api.v1 import companies, live
from src.config import PROCESSED

HAVE_WEB = all(importlib.util.find_spec(m) for m in ("pydantic", "fastapi", "httpx"))
web = pytest.mark.skipif(not HAVE_WEB, reason="fastapi/pydantic/httpx not installed (CI installs requirements.txt only)")
NOW = datetime(2026, 11, 18, 15, 0, tzinfo=timezone.utc)        # Wednesday 10:00 in New York (EST)


@pytest.fixture(scope="module", autouse=True)
def isolated_cache(tmp_path_factory):
    mp = pytest.MonkeyPatch()
    mp.setenv("EARNINGS_CACHE_DIR", str(tmp_path_factory.mktemp("cache")))
    yield
    mp.undo()


def utc(y, m, d, h=0, mi=0, s=0) -> datetime:
    return datetime(y, m, d, h, mi, s, tzinfo=timezone.utc)


# ======================================================================== 1. expected_release_passed
# (report date, session, build time in UTC, expected). New York is UTC-5 in November, UTC-4 in July.
RELEASE_CASES = [
    # a pre-market report dated today: out from 06:00 New York = 11:00 UTC
    (date(2026, 11, 18), "pre_market", utc(2026, 11, 18, 10, 59, 59), False),
    (date(2026, 11, 18), "pre_market", utc(2026, 11, 18, 11, 0, 0), True),       # at the deadline: passed (as `predict` tests it)
    (date(2026, 11, 18), "pre_market", utc(2026, 11, 18, 15, 0, 0), True),
    (date(2026, 11, 18), "pre_market", utc(2026, 11, 17, 23, 0, 0), False),      # the evening before
    # an after-close report dated today: out from the 16:00 close = 21:00 UTC
    (date(2026, 11, 18), "after_close", utc(2026, 11, 18, 15, 0, 0), False),
    (date(2026, 11, 18), "after_close", utc(2026, 11, 18, 20, 59, 59), False),
    (date(2026, 11, 18), "after_close", utc(2026, 11, 18, 21, 0, 0), True),
    (date(2026, 11, 18), "after_close", utc(2026, 11, 19, 1, 0, 0), True),
    # the day after Thanksgiving closes at 13:00, so an after-close report is out from 18:00 UTC
    (date(2026, 11, 27), "after_close", utc(2026, 11, 27, 17, 59, 59), False),
    (date(2026, 11, 27), "after_close", utc(2026, 11, 27, 18, 0, 0), True),
    # intraday: from the 09:30 open = 14:30 UTC
    (date(2026, 11, 18), "intraday", utc(2026, 11, 18, 14, 29, 59), False),
    (date(2026, 11, 18), "intraday", utc(2026, 11, 18, 14, 30, 0), True),
    # a report dated yesterday (an old build, or a calendar not yet moved on): long out, either session
    (date(2026, 11, 17), "after_close", NOW, True),
    (date(2026, 11, 17), "pre_market", NOW, True),
    # a weekend: the same clock times on that date; a Monday report is not out over the weekend
    (date(2026, 11, 14), "pre_market", utc(2026, 11, 14, 10, 59, 0), False),     # Saturday
    (date(2026, 11, 14), "pre_market", utc(2026, 11, 14, 11, 0, 0), True),
    (date(2026, 11, 15), "after_close", utc(2026, 11, 15, 20, 59, 0), False),    # Sunday: 16:00, not a session close
    (date(2026, 11, 15), "after_close", utc(2026, 11, 15, 21, 0, 0), True),
    (date(2026, 11, 16), "pre_market", utc(2026, 11, 14, 15, 0, 0), False),      # Monday's report, built on Saturday
    (date(2026, 11, 16), "after_close", utc(2026, 11, 15, 23, 0, 0), False),     # ... or on Sunday evening
    (date(2026, 11, 16), "pre_market", utc(2026, 11, 16, 11, 0, 0), True),
    # daylight saving: 06:00 EDT is 10:00 UTC
    (date(2026, 7, 15), "pre_market", utc(2026, 7, 15, 9, 59, 59), False),
    (date(2026, 7, 15), "pre_market", utc(2026, 7, 15, 10, 0, 0), True),
    (date(2026, 7, 15), "after_close", utc(2026, 7, 15, 19, 59, 59), False),
    (date(2026, 7, 15), "after_close", utc(2026, 7, 15, 20, 0, 0), True),
]


@pytest.mark.parametrize("report_date,session,now,expected", RELEASE_CASES,
                         ids=[f"{d}-{s}-{n:%m%d %H:%M:%S}" for d, s, n, _ in RELEASE_CASES])
def test_release_passed_follows_the_projects_deadline(cal, report_date, session, now, expected):
    assert live.release_passed(report_date, session, now, cal) is expected


def test_release_passed_is_the_rule_src_live_predict_uses_and_reads_a_naive_time_as_utc(cal):
    assert live.release_deadline is project_live.release_deadline         # one rule, not a copy
    d = date(2026, 11, 18)
    deadline = project_live.release_deadline(d, "after_close", cal)
    assert deadline.isoformat() == "2026-11-18T16:00:00-05:00"
    for offset in (timedelta(seconds=-1), timedelta(0), timedelta(seconds=1)):
        now = deadline.astimezone(timezone.utc) + offset
        assert live.release_passed(d, "after_close", now, cal) is (now >= deadline)      # exactly `predict`'s test
        assert live.release_passed(d, "after_close", now.replace(tzinfo=None), cal) is (now >= deadline)
    et = deadline - timedelta(hours=2)                                  # an aware time in another zone
    assert live.release_passed(d, "after_close", et, cal) is False


def v0_row(ticker, report_date, session, registered=False, source="av_calendar"):
    """A row as `app.api.data.upcoming` returns it."""
    return {"ticker": ticker, "report_date": report_date, "expected_session": session, "session_source": source,
            "expected_reaction_day": report_date, "registered": registered}


@pytest.fixture
def fake_calendar(monkeypatch):
    """`data.upcoming` replaced by a fake that honours `limit` like the real one (`head(limit)`)."""
    state = {"rows": [], "limits": []}

    def upcoming(cal, today, registered, limit=40):
        state["limits"].append(limit)
        return [r for r in state["rows"] if r["report_date"] >= today.isoformat()][:limit]

    monkeypatch.setattr(data, "upcoming", upcoming)
    return state


def test_upcoming_reports_mark_each_row_at_the_build_time(cal, fake_calendar):
    fake_calendar["rows"] = [
        v0_row("PRE", "2026-11-18", "pre_market"),        # today, 06:00 has passed at 10:00 New York
        v0_row("EVE", "2026-11-18", "after_close"),       # today, the close is still ahead
        v0_row("TOM", "2026-11-19", "pre_market"),
        v0_row("SAT", "2026-11-21", "after_close"),       # a weekend date
        v0_row("OLD", "2026-11-17", "after_close"),       # dated before today: not an upcoming report, dropped by V0's filter
    ]
    out = live.upcoming_reports(cal, date(2026, 11, 18), set(), {"PRE": "Pre Inc."}, NOW)
    assert [(u["ticker"], u["expected_release_passed"]) for u in out] == [
        ("PRE", True), ("EVE", False), ("TOM", False), ("SAT", False)]
    assert out[0] == {"ticker": "PRE", "company": "Pre Inc.", "report_date": "2026-11-18", "session": "pre_market",
                      "session_source": "av_calendar", "reaction_day_expected": "2026-11-18", "registered": False,
                      "expected_release_passed": True}
    later = live.upcoming_reports(cal, date(2026, 11, 18), set(), {}, utc(2026, 11, 18, 21, 0, 0))
    assert [u["expected_release_passed"] for u in later] == [True, True, False, False]       # 16:00 New York: EVE is out too
    old_build = live.upcoming_reports(cal, date(2026, 11, 18), set(), {}, utc(2026, 11, 19, 15, 0, 0))
    assert [u["ticker"] for u in old_build] == ["PRE", "EVE", "TOM", "SAT"]        # the same calendar read, judged a day on
    assert [u["expected_release_passed"] for u in old_build] == [True, True, True, False]


def test_a_row_dated_before_the_build_day_is_judged_by_the_same_rule_not_dropped(cal):
    """V0's calendar filter never hands one in, but a row that is (a lagging calendar file) is simply out."""
    rows = [{"ticker": "OLD", "report_date": "2026-11-17", "session": "after_close"}]
    assert live.mark_released(rows, cal, NOW) == [{**rows[0], "expected_release_passed": True}]
    assert rows == [{"ticker": "OLD", "report_date": "2026-11-17", "session": "after_close"}]       # the input is not changed


def test_the_whole_calendar_is_returned_not_the_first_forty(cal, fake_calendar):
    fake_calendar["rows"] = [v0_row(f"T{i:03d}", "2026-11-24", "after_close") for i in range(173)]
    out = live.upcoming_reports(cal, date(2026, 11, 18), set(), {}, NOW)
    assert len(out) == 173 and [u["ticker"] for u in out] == [f"T{i:03d}" for i in range(173)]
    assert fake_calendar["limits"] and min(fake_calendar["limits"]) > 10_000        # a slice bound, not a cap
    assert not hasattr(live, "UPCOMING_LIMIT")


def make_shared(cal, monkeypatch, rows):
    sh = object.__new__(companies.Shared)
    sh.cal, sh.names, sh._upcoming = cal, {}, {}
    calls = []
    monkeypatch.setattr(data, "upcoming", lambda c, t, r, limit=40: calls.append(limit) or list(rows))
    return sh, calls


def test_the_company_calendar_is_read_once_but_judged_at_each_build_time(cal, monkeypatch):
    sh, calls = make_shared(cal, monkeypatch, [v0_row("AAA", "2026-11-18", "after_close")])
    first = sh.upcoming(date(2026, 11, 18), set(), NOW)
    second = sh.upcoming(date(2026, 11, 18), set(), utc(2026, 11, 18, 21, 0, 0))
    assert [u["expected_release_passed"] for u in first] == [False]
    assert [u["expected_release_passed"] for u in second] == [True]
    assert len(calls) == 1 and calls[0] > 10_000                              # one read, uncapped
    assert "expected_release_passed" not in sh._upcoming[(date(2026, 11, 18), frozenset())][0]


@web
def test_the_real_upcoming_calendar_is_whole_and_flagged():
    if not (PROCESSED / "events.csv").exists():
        pytest.skip("data/processed is missing")
    lv, _ = live.build_live_pending(NOW)
    assert all(isinstance(u.expected_release_passed, bool) for u in lv.upcoming)
    today = NOW.astimezone(data.ET).date()
    assert all(u.report_date >= today for u in lv.upcoming)
    assert all(u.expected_release_passed is False for u in lv.upcoming if u.report_date > today)    # tomorrow on is ahead at 10:00
    from src.tradingcal import TradingCalendar
    whole = data.upcoming(TradingCalendar.from_prices(), today, set(), limit=sys.maxsize)
    assert [(u.ticker, u.report_date.isoformat()) for u in lv.upcoming] == [(r["ticker"], r["report_date"]) for r in whole]


@web
def test_openapi_carries_expected_release_passed_with_its_rule():
    from app.api.v1 import schema
    schemas = schema.build_openapi()["components"]["schemas"]
    up = schemas["UpcomingReport"]
    assert "expected_release_passed" in up["required"] and up["properties"]["expected_release_passed"]["type"] == "boolean"
    rule = up["properties"]["expected_release_passed"]["description"]
    assert "src.live.release_deadline" in rule and "16:00" in rule and "06:00" in rule and "generated_at_utc" in rule
    assert "nothing cut off" in schemas["LivePayload"]["properties"]["upcoming"]["description"]
    assert "UpcomingReport" in schemas["CompanyPayload"]["properties"]["upcoming"]["items"]["$ref"]
