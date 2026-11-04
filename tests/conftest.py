"""Shared fixtures: an independent NYSE calendar (the test oracle) and small builders.

The synthetic calendar is built from holiday *rules* written here, not from
src.tradingcal, so a bug in the module under test cannot also hide in its oracle.
"""
from __future__ import annotations

import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:          # `pytest` without `python -m` does not add the root
    sys.path.insert(0, str(ROOT))

from src.tradingcal import TradingCalendar  # noqa: E402

FIXTURES = Path(__file__).parent / "fixtures"

# One-off full-day closures that are not rule-based.
SPECIAL_CLOSURES = {
    date(2004, 6, 11),    # President Reagan day of mourning
    date(2007, 1, 2),     # President Ford day of mourning
    date(2012, 10, 29), date(2012, 10, 30),     # Hurricane Sandy
    date(2018, 12, 5),    # President G.H.W. Bush day of mourning
    date(2025, 1, 9),     # President Carter day of mourning
}


def nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    """n-th (1-based) weekday of a month; n=-1 is the last one."""
    if n > 0:
        d = date(year, month, 1)
        d += timedelta(days=(weekday - d.weekday()) % 7 + 7 * (n - 1))
        return d
    d = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    return d - timedelta(days=(d.weekday() - weekday) % 7)


def easter(year: int) -> date:
    """Western Easter Sunday (anonymous Gregorian algorithm)."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    el = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * el) // 451
    month, day = divmod(h + el - 7 * m + 114, 31)
    return date(year, month, day + 1)


def observed(d: date, *, saturday_to_friday: bool = True) -> date | None:
    """NYSE observed date of a fixed holiday: Sunday -> Monday, Saturday -> Friday.

    New Year's Day falling on a Saturday is *not* observed on the Friday (the exchange
    stays open on Dec 31), hence saturday_to_friday=False for it.
    """
    if d.weekday() == 6:
        return d + timedelta(days=1)
    if d.weekday() == 5:
        return d - timedelta(days=1) if saturday_to_friday else None
    return d


def nyse_holidays(year: int) -> set[date]:
    """Full-day NYSE closures in `year` from the published rules (2004-2027)."""
    days = {
        nth_weekday(year, 1, 0, 3),                 # Martin Luther King Jr. Day (3rd Monday)
        nth_weekday(year, 2, 0, 3),                 # Washington's Birthday
        easter(year) - timedelta(days=2),           # Good Friday
        nth_weekday(year, 5, 0, -1),                # Memorial Day
        nth_weekday(year, 9, 0, 1),                 # Labor Day
        nth_weekday(year, 11, 3, 4),                # Thanksgiving
    }
    for d, sat in ((date(year, 1, 1), False), (date(year, 7, 4), True), (date(year, 12, 25), True)):
        o = observed(d, saturday_to_friday=sat)
        if o:
            days.add(o)
    if year >= 2022:                                # Juneteenth became a market holiday in 2022
        days.add(observed(date(year, 6, 19)))
    return days | {d for d in SPECIAL_CLOSURES if d.year == year}


def synthetic_sessions(start: date, end: date) -> list[date]:
    """Weekdays between start and end inclusive, minus the NYSE holidays."""
    holidays = set().union(*(nyse_holidays(y) for y in range(start.year, end.year + 1)))
    days, d = [], start
    while d <= end:
        if d.weekday() < 5 and d not in holidays:
            days.append(d)
        d += timedelta(days=1)
    return days


@pytest.fixture(scope="session")
def cal() -> TradingCalendar:
    """Synthetic NYSE calendar 2003-2027 built from rules (no price files needed)."""
    return TradingCalendar(synthetic_sessions(date(2003, 1, 2), date(2027, 12, 31)))
