"""EDGE_CASES A.1-A.4 and A.6: UTC to New York time, sessions, reaction days, the calendar.

Every expected value is written out by hand (or comes from the independent rule-based
calendar in conftest), never computed with the function under test.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pandas as pd
import pytest

from src.config import ET, PRICES_DIR
from src.tradingcal import (CLOSE, EARLY_CLOSE, NYSE_HOLIDAYS, OPEN, TradingCalendar,
                            early_close, to_et)

from conftest import nyse_holidays, synthetic_sessions


def et(y, mo, d, h, mi=0, s=0) -> datetime:
    """New York wall-clock time as an aware datetime."""
    return datetime(y, mo, d, h, mi, s, tzinfo=ET)


# ------------------------------------------------------------ A.1 UTC -> ET (verified examples)
def test_nvda_after_close_example():
    """NVDA 2026-08-26T20:21:19Z is 16:21 EDT, after the close (EDGE_CASES A.1)."""
    t = to_et("2026-08-26T20:21:19Z")
    assert (t.hour, t.minute, t.second) == (16, 21, 19)
    assert t.utcoffset() == timedelta(hours=-4)
    assert t.tzinfo.key == "America/New_York"


def test_adi_pre_market_example():
    """ADI 2026-08-19T11:03:13Z is 07:03 EDT, pre-market (EDGE_CASES A.1)."""
    t = to_et("2026-08-19T11:03:13Z")
    assert (t.hour, t.minute, t.second) == (7, 3, 13)
    assert t.utcoffset() == timedelta(hours=-4)


def test_naive_string_is_treated_as_utc_not_local():
    """SEC acceptance stamps look local but are UTC: a stamp without a Z is still UTC."""
    assert to_et("2026-08-26T20:21:19") == to_et("2026-08-26T20:21:19Z")


def test_session_and_reaction_for_verified_examples(cal):
    nvda = to_et("2026-08-26T20:21:19Z")
    assert cal.session_of(nvda) == ("after_close", 0)
    assert cal.reaction_day(nvda) == date(2026, 8, 27)
    adi = to_et("2026-08-19T11:03:13Z")
    assert cal.session_of(adi) == ("pre_market", 0)
    assert cal.reaction_day(adi) == date(2026, 8, 19)


# ------------------------------------------------------------ A.2 DST switches
@pytest.mark.parametrize("utc_stamp, wall_clock, offset_hours", [
    # 2026 spring forward: Sunday 2026-03-08, 02:00 EST jumps to 03:00 EDT at 07:00 UTC
    ("2026-03-08T06:59:59Z", "2026-03-08 01:59:59", -5),
    ("2026-03-08T07:00:00Z", "2026-03-08 03:00:00", -4),
    ("2026-03-06T21:30:00Z", "2026-03-06 16:30:00", -5),      # Friday before: EST
    ("2026-03-09T20:30:00Z", "2026-03-09 16:30:00", -4),      # Monday after: EDT
    # 2026 fall back: Sunday 2026-11-01, 02:00 EDT falls back to 01:00 EST at 06:00 UTC
    ("2026-11-01T05:59:59Z", "2026-11-01 01:59:59", -4),
    ("2026-11-01T06:00:00Z", "2026-11-01 01:00:00", -5),
    ("2026-10-30T20:30:00Z", "2026-10-30 16:30:00", -4),      # Friday before: EDT
    ("2026-11-02T21:30:00Z", "2026-11-02 16:30:00", -5),      # Monday after: EST
    # the 2007 rule change: DST began the second Sunday of March (11th) instead of the first of April
    ("2006-03-20T20:00:00Z", "2006-03-20 15:00:00", -5),      # 2006: still EST in late March
    ("2007-03-20T20:00:00Z", "2007-03-20 16:00:00", -4),      # 2007: already EDT
    ("2006-04-02T06:59:59Z", "2006-04-02 01:59:59", -5),      # 2006 start (first Sunday of April)
    ("2006-04-02T07:00:00Z", "2006-04-02 03:00:00", -4),
    ("2007-03-11T06:59:59Z", "2007-03-11 01:59:59", -5),      # 2007 start (second Sunday of March)
    ("2007-03-11T07:00:00Z", "2007-03-11 03:00:00", -4),
    # ... and ended the first Sunday of November (4th) instead of the last of October
    ("2006-10-29T05:59:59Z", "2006-10-29 01:59:59", -4),      # 2006 end (last Sunday of October)
    ("2006-10-29T06:00:00Z", "2006-10-29 01:00:00", -5),
    ("2006-11-01T20:00:00Z", "2006-11-01 15:00:00", -5),
    ("2007-10-29T20:00:00Z", "2007-10-29 16:00:00", -4),      # 2007: still EDT on Oct 29
    ("2007-11-04T05:59:59Z", "2007-11-04 01:59:59", -4),      # 2007 end (first Sunday of November)
    ("2007-11-04T06:00:00Z", "2007-11-04 01:00:00", -5),
])
def test_utc_to_et_across_dst_switches(utc_stamp, wall_clock, offset_hours):
    t = to_et(utc_stamp)
    assert t.strftime("%Y-%m-%d %H:%M:%S") == wall_clock
    assert t.utcoffset() == timedelta(hours=offset_hours)
    # the conversion must not change the instant
    assert t.astimezone(timezone.utc) == datetime.fromisoformat(utc_stamp.replace("Z", "+00:00"))


def test_offset_is_never_a_constant_over_20_years():
    """A hard-coded -4/-5 would be wrong half the year: January is EST, July is EDT, every year."""
    for year in range(2004, 2027):
        assert to_et(f"{year}-01-15T15:00:00Z").utcoffset() == timedelta(hours=-5)
        assert to_et(f"{year}-07-15T15:00:00Z").utcoffset() == timedelta(hours=-4)


def test_same_utc_time_is_different_session_in_summer_and_winter(cal):
    """20:30 UTC is 16:30 EDT in summer (after close) but 15:30 EST in winter (intraday)."""
    assert cal.session_of(to_et("2026-07-15T20:30:00Z")) == ("after_close", 0)
    assert cal.session_of(to_et("2026-12-15T20:30:00Z")) == ("intraday", 0)


# ------------------------------------------------------------ A.3 session -> reaction day
@pytest.mark.parametrize("ts, session, nontrading, reaction", [
    # Wednesday 2026-08-26 is a normal session; boundaries are exact
    (et(2026, 8, 26, 4, 0), "pre_market", 0, date(2026, 8, 26)),
    (et(2026, 8, 26, 9, 29, 59), "pre_market", 0, date(2026, 8, 26)),
    (et(2026, 8, 26, 9, 30, 0), "intraday", 0, date(2026, 8, 26)),
    (et(2026, 8, 26, 12, 0), "intraday", 0, date(2026, 8, 26)),
    (et(2026, 8, 26, 15, 59, 59), "intraday", 0, date(2026, 8, 26)),
    (et(2026, 8, 26, 16, 0, 0), "after_close", 0, date(2026, 8, 27)),
    (et(2026, 8, 26, 23, 59, 59), "after_close", 0, date(2026, 8, 27)),
    # Friday after the close -> Monday
    (et(2026, 8, 28, 16, 5), "after_close", 0, date(2026, 8, 31)),
    # A.4 weekend / holiday releases roll to the next session and are flagged
    (et(2026, 8, 29, 10, 0), "pre_market", 1, date(2026, 8, 31)),       # Saturday
    (et(2026, 8, 30, 18, 0), "pre_market", 1, date(2026, 8, 31)),       # Sunday evening
    (et(2026, 9, 7, 10, 0), "pre_market", 1, date(2026, 9, 8)),         # Labor Day
    (et(2026, 4, 3, 8, 38), "pre_market", 1, date(2026, 4, 6)),         # Good Friday
    (et(2026, 11, 26, 10, 0), "pre_market", 1, date(2026, 11, 27)),     # Thanksgiving
    # the evening before Thanksgiving: reaction is the Friday, never the closed Thursday
    (et(2026, 11, 25, 16, 30), "after_close", 0, date(2026, 11, 27)),
    # Christmas 2026 falls on a Friday (closed); a Thursday after-close release reacts on Monday
    (et(2026, 12, 24, 14, 0), "after_close", 0, date(2026, 12, 28)),
])
def test_session_and_reaction_day(cal, ts, session, nontrading, reaction):
    assert cal.session_of(ts) == (session, nontrading)
    assert cal.reaction_day(ts) == reaction


def test_intraday_is_flagged_by_session_label(cal):
    """Intraday releases keep the same-day reaction day; the label lets analyses exclude them."""
    ts = et(2026, 8, 26, 11, 30)
    assert cal.session_of(ts)[0] == "intraday"
    assert cal.reaction_day(ts) == date(2026, 8, 26)


def test_non_trading_day_release_pre_close_day(cal):
    """Saturday release: reaction Monday, pre_close the Friday before (the last close before it)."""
    rd = cal.reaction_day(et(2026, 8, 29, 10, 0))
    assert rd == date(2026, 8, 31)
    assert cal.pre_close_day(rd) == date(2026, 8, 28)


def test_pre_close_day_skips_holiday(cal):
    assert cal.pre_close_day(date(2026, 11, 27)) == date(2026, 11, 25)     # Thanksgiving closed
    assert cal.pre_close_day(date(2026, 8, 31)) == date(2026, 8, 28)       # weekend


def test_aware_utc_input_is_converted_not_misread(cal):
    """Passing a UTC datetime must give the same answer as the New York one."""
    utc = datetime(2026, 8, 26, 20, 21, 19, tzinfo=timezone.utc)
    assert cal.session_of(utc) == ("after_close", 0)
    assert cal.reaction_day(utc) == date(2026, 8, 27)
    # 13:00 UTC = 09:00 EDT = pre-market, although the UTC clock reads 13:00 (intraday if misread)
    morning = datetime(2026, 8, 26, 13, 0, tzinfo=timezone.utc)
    assert cal.session_of(morning) == ("pre_market", 0)


def test_naive_input_is_new_york_wall_time(cal):
    assert cal.session_of(datetime(2026, 8, 26, 16, 21)) == ("after_close", 0)


def test_reaction_day_from_session_label(cal):
    """Alpha Vantage gives a date and a label only."""
    assert cal.reaction_day_from_session(date(2026, 8, 26), "after_close") == date(2026, 8, 27)
    assert cal.reaction_day_from_session(date(2026, 8, 26), "pre_market") == date(2026, 8, 26)
    assert cal.reaction_day_from_session(date(2026, 8, 28), "after_close") == date(2026, 8, 31)
    assert cal.reaction_day_from_session(date(2026, 8, 29), "pre_market") == date(2026, 8, 31)
    assert cal.reaction_day_from_session(date(2026, 11, 25), "after_close") == date(2026, 11, 27)


# ------------------------------------------------------------ A.4 calendar and early closes
def test_thanksgiving_2026_closed_and_black_friday_early(cal):
    assert not cal.is_session(date(2026, 11, 26))
    assert cal.is_session(date(2026, 11, 27))
    assert cal.close_time(date(2026, 11, 27)) == time(13, 0)
    assert cal.close_time(date(2026, 11, 25)) == time(16, 0)
    assert cal.next_session(date(2026, 11, 25)) == date(2026, 11, 27)


@pytest.mark.parametrize("ts, session, reaction", [
    (et(2026, 11, 27, 9, 0), "pre_market", date(2026, 11, 27)),
    (et(2026, 11, 27, 12, 59, 59), "intraday", date(2026, 11, 27)),
    (et(2026, 11, 27, 13, 0, 0), "after_close", date(2026, 11, 30)),
    (et(2026, 11, 27, 13, 30), "after_close", date(2026, 11, 30)),       # after the 1 pm close
    (et(2026, 11, 27, 15, 0), "after_close", date(2026, 11, 30)),
    (et(2026, 11, 27, 16, 5), "after_close", date(2026, 11, 30)),
    # a 13:30 release on an ordinary Friday is still intraday
    (et(2026, 11, 20, 13, 30), "intraday", date(2026, 11, 20)),
    (et(2026, 12, 24, 13, 30), "after_close", date(2026, 12, 28)),       # Christmas Eve 2026 closes at 1 pm
])
def test_early_close_releases(cal, ts, session, reaction):
    assert cal.session_of(ts)[0] == session
    assert cal.reaction_day(ts) == reaction


EARLY_CLOSES = [   # NYSE 1 pm closes (nyse.com history)
    date(2004, 11, 26), date(2005, 11, 25), date(2006, 7, 3), date(2006, 11, 24),
    date(2007, 7, 3), date(2007, 11, 23), date(2007, 12, 24), date(2008, 7, 3),
    date(2008, 11, 28), date(2008, 12, 24), date(2012, 7, 3), date(2012, 11, 23),
    date(2012, 12, 24), date(2013, 7, 3), date(2013, 11, 29), date(2013, 12, 24),
    date(2014, 7, 3), date(2014, 11, 28), date(2014, 12, 24), date(2017, 7, 3),
    date(2017, 11, 24), date(2018, 7, 3), date(2018, 11, 23), date(2018, 12, 24),
    date(2019, 7, 3), date(2019, 11, 29), date(2019, 12, 24), date(2020, 11, 27),
    date(2020, 12, 24), date(2022, 11, 25), date(2023, 7, 3), date(2023, 11, 24),
    date(2024, 7, 3), date(2024, 11, 29), date(2024, 12, 24), date(2025, 7, 3),
    date(2025, 11, 28), date(2025, 12, 24), date(2026, 11, 27), date(2026, 12, 24),
]
NOT_EARLY = [      # full days next to the early closes, and holidays (a closed day is not "early")
    date(2020, 7, 2), date(2020, 7, 3), date(2015, 7, 3), date(2021, 12, 23), date(2021, 12, 24),
    date(2022, 12, 23), date(2026, 7, 2), date(2026, 7, 3), date(2026, 12, 23), date(2026, 12, 25),
    date(2026, 11, 26), date(2026, 11, 25), date(2027, 12, 24), date(2027, 11, 25),
    date(2024, 11, 28), date(2025, 11, 27), date(2023, 12, 22), date(2026, 8, 3),
    date(2020, 12, 25), date(2017, 12, 22),
]


@pytest.mark.parametrize("d", EARLY_CLOSES)
def test_early_close_rule_matches_nyse_history(d):
    assert early_close(d), f"{d} closed at 1 pm on the NYSE"


@pytest.mark.parametrize("d", NOT_EARLY)
def test_no_early_close_on_ordinary_days(d):
    assert not early_close(d), f"{d} was a full day or a holiday"


def test_early_close_2027_schedule():
    """Day after Thanksgiving 2027 is Nov 26; Dec 24, 2027 is the observed Christmas holiday."""
    assert early_close(date(2027, 11, 26))
    assert not early_close(date(2027, 12, 24))
    assert date(2027, 12, 24) in NYSE_HOLIDAYS


def test_early_close_never_on_weekend():
    assert not early_close(date(2026, 12, 26))     # Saturday after Christmas


def test_future_sessions_exclude_published_holidays(cal):
    for d in NYSE_HOLIDAYS:
        assert not cal.is_session(d)
    assert cal.is_session(date(2026, 11, 4)) and cal.is_session(date(2026, 12, 11))


# ------------------------------------------------------------ the calendar built from price data
@pytest.fixture(scope="module")
def price_calendar():
    if not (PRICES_DIR / "QQQ.csv.gz").exists():
        pytest.skip("QQQ prices not downloaded")
    return TradingCalendar.from_prices()


def test_price_calendar_matches_independent_nyse_rules(price_calendar):
    """The union of QQQ/SPY dates equals the rule-based NYSE calendar for 2003 onwards.

    It also proves the one-off closures (Sandy 2012, mourning days) are handled without being
    hard-coded in the module: they are simply absent from the price data.
    """
    last_price_day = max(pd.read_csv(PRICES_DIR / "QQQ.csv.gz", usecols=["date"])["date"])
    last = date.fromisoformat(last_price_day)
    expected = synthetic_sessions(date(2003, 1, 2), last)
    actual = [d for d in price_calendar.sessions if d <= last]
    assert actual == expected


def test_price_calendar_has_no_sandy_or_mourning_days(price_calendar):
    for d in (date(2012, 10, 29), date(2012, 10, 30), date(2018, 12, 5), date(2025, 1, 9),
              date(2007, 1, 2), date(2004, 6, 11)):
        assert not price_calendar.is_session(d)


def test_price_calendar_extends_with_rule_based_future_days(price_calendar):
    assert price_calendar.is_session(date(2026, 12, 11))
    assert not price_calendar.is_session(date(2026, 11, 26))
    assert price_calendar.sessions[-1] <= date(2027, 3, 31)


def test_oracle_holidays_match_module_constants():
    """The module's published 2026-27 list agrees with the independently coded rules."""
    assert NYSE_HOLIDAYS == nyse_holidays(2026) | nyse_holidays(2027)


# ------------------------------------------------------------ lookups
def test_next_prev_and_roll(cal):
    assert cal.next_session(date(2026, 8, 28)) == date(2026, 8, 31)        # Friday -> Monday
    assert cal.next_session(date(2026, 8, 29)) == date(2026, 8, 31)        # Saturday -> Monday
    assert cal.prev_session(date(2026, 8, 31)) == date(2026, 8, 28)
    assert cal.prev_session(date(2026, 8, 29)) == date(2026, 8, 28)
    assert cal.session_on_or_after(date(2026, 8, 28)) == date(2026, 8, 28)
    assert cal.session_on_or_after(date(2026, 8, 29)) == date(2026, 8, 31)


def test_offset_and_distance(cal):
    assert cal.offset(date(2026, 8, 27), -2) == date(2026, 8, 25)
    assert cal.offset(date(2026, 8, 28), 1) == date(2026, 8, 31)
    assert cal.offset(date(2026, 11, 25), 1) == date(2026, 11, 27)
    assert cal.distance(date(2026, 8, 26), date(2026, 8, 28)) == 2
    assert cal.distance(date(2026, 8, 28), date(2026, 8, 31)) == 1
    assert cal.distance(date(2026, 8, 31), date(2026, 8, 28)) == -1


def test_offset_outside_calendar_raises_instead_of_wrapping(cal):
    """sessions[-5] would silently return a date from the end of the list."""
    with pytest.raises(ValueError):
        cal.offset(cal.sessions[2], -5)
    with pytest.raises(ValueError):
        cal.offset(cal.sessions[-1], 1)
    with pytest.raises(ValueError):
        cal.offset(date(2026, 8, 29), 1)           # a Saturday is not a session


def test_next_session_beyond_the_calendar_raises(cal):
    with pytest.raises(ValueError):
        cal.next_session(cal.sessions[-1])
    with pytest.raises(ValueError):
        cal.prev_session(cal.sessions[0])


def test_constants():
    assert OPEN == time(9, 30) and CLOSE == time(16, 0) and EARLY_CLOSE == time(13, 0)


def test_et_is_zoneinfo_not_a_fixed_offset():
    assert isinstance(ET, ZoneInfo)
    assert ET.key == "America/New_York"
