"""`/api/v1/events`, `/api/v1/validation`, `/api/v1/health` and `/api/v1/meta`.

events      the full event field in columnar form. Moves are descriptive and shown for every split;
            there is no model prediction or error here, for any split.
validation  the tables V0 serves (validation split only, `app.api.data.results_section`). src.evaluate
            writes summary tables only, not per-report validation predictions, so none are shown.
health      the V0 health section (`app.api.data.health_section`).
meta        generated time, commit, live-window progress and the plain names of the predictors.

Needs only pandas; the pydantic models are imported inside the builders.
"""
from __future__ import annotations

import math
from datetime import datetime

import numpy as np
import pandas as pd

from src.live import LIVE_MODELS
from src.tradingcal import TradingCalendar

from .. import data
from . import live as live_mod
from . import sources


# ------------------------------------------------------------------------------------ events
def build_events(events: pd.DataFrame | None = None, unmeasured: int | None = None,
                 now_utc: datetime | None = None, source: str = "live"):
    from .models import EventsPayload
    if events is None:
        events, unmeasured = sources.event_table()
    tickers = sorted(events["ticker"].unique())
    index = {t: i for i, t in enumerate(tickers)}
    uni = sources.universe()
    tech = dict(zip(uni["ticker"], uni["tech"].astype(int)))
    return EventsPayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source,
        "data_as_of": events["reaction_day"].max() if len(events) else None, "tickers": tickers, "n": len(events),
        "date": events["release_date_et"].tolist(),
        "ticker_index": [index[t] for t in events["ticker"]],
        "abs_move": [round(float(v), 6) for v in events["abs_move"]],
        "tech": [tech.get(t, 0) for t in events["ticker"]],
        "split": events["split"].tolist(), "session": events["session"].tolist(),
        "unmeasured": int(unmeasured or 0)})


# ------------------------------------------------------------------------------------ validation
def paired_ci95(mean_diff, p_value, n) -> tuple[float, float] | tuple[None, None]:
    """95 % confidence interval of a paired t-test's mean difference, from the published numbers only.

    With a two-sided p-value and n pairs the t statistic is |t| = t.isf(p / 2, n - 1), the standard error
    is |mean_diff| / |t| and the interval is mean_diff +- t.ppf(0.975, n - 1) * se. No model is refitted.
    (None, None) where that cannot be derived: a missing number, n < 2, p outside (0, 1) (t infinite or
    zero) or a zero mean difference (the standard error is then undetermined).
    """
    from scipy import stats
    try:
        mean_diff, p_value, n = float(mean_diff), float(p_value), int(n)
    except (TypeError, ValueError, OverflowError):
        return None, None
    if not (n >= 2 and 0 < p_value < 1 and math.isfinite(mean_diff) and mean_diff != 0):
        return None, None
    df = n - 1
    with np.errstate(all="ignore"):                         # an enormous difference overflows to inf: caught below
        se = abs(mean_diff) / stats.t.isf(p_value / 2, df)
        half = stats.t.ppf(0.975, df) * se
    low, high = mean_diff - half, mean_diff + half
    return (low, high) if math.isfinite(low) and math.isfinite(high) else (None, None)


def build_validation(now_utc: datetime | None = None, source: str = "live", events: pd.DataFrame | None = None):
    from .models import ValidationPayload
    r = data.results_section()
    if events is None:
        events = sources.event_table()[0]
    val = events[events["split"] == "val"]
    tests = []
    for t in r["tests"]:
        low = high = None
        if "paired t-test" in str(t.get("test")):
            low, high = paired_ci95(t.get("mean_diff"), t.get("p_value"), t.get("n"))
        tests.append({**t, "ci95_low": low, "ci95_high": high})
    r = {**r, "tests": tests}
    committed = val["reaction_day"].max() if len(val) else None
    return ValidationPayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source,
        "data_as_of": committed, "split": r["split"],
        "regression": r["regression"], "classification": r["classification"], "tests": r["tests"],
        "class_balance": r["class_balance"], "selected": r["selected"], "figures": r["figures"],
        "per_report_predictions_available": False})


# ------------------------------------------------------------------------------------ health
def build_health(now_utc: datetime | None = None, source: str = "live"):
    from .models import HealthPayload
    h = data.health_section()
    as_of = h["prices"].get("market_last")                 # the last trading session with a price bar
    events = {"filings": None, "events": None, "companies": None, "timing_agree_rate": None,
              "session_counts": None, **(h["events"] or {})}
    return HealthPayload.model_validate({"generated_at_utc": sources.now_utc_str(now_utc), "source": source,
                                         "data_as_of": as_of, **{**h, "events": events}})


# ------------------------------------------------------------------------------------ meta
def model_infos(keys: list[str]) -> list[dict]:
    versions = dict(LIVE_MODELS)
    out = []
    for k in keys:
        label, kind, description = sources.MODEL_TEXT.get(k, (k, "model", "A model locked before the live test."))
        version = versions.get(k)
        out.append({"key": k, "label": label, "description": description, "kind": kind, "version": version,
                    "frozen_on": sources.model_version_date(version)})
    return out


def build_meta(live, now_utc: datetime | None = None, source: str = "live"):
    from .models import Meta
    now_utc = now_utc or datetime.now(data.timezone.utc)
    cal = TradingCalendar.from_prices()
    today = now_utc.astimezone(data.ET).date()
    names = sources.names()
    registered = {(r.ticker, r.report_date.isoformat()) for r in live.reports}
    upcoming = live_mod.upcoming_reports(cal, today, registered, names, limit=None)
    scored = sum(r.status == "scored" for r in live.reports)
    head = data.git("log", "-1", "--format=%h%x09%cI%x09%s").split("\t")
    market = data.market_last()
    return Meta.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source, "data_as_of": market,
        "commit": dict(zip(["sha", "committed", "subject"], head)) if len(head) == 3 else None,
        "data_through": None if market is None else market.isoformat(),
        "live_window": live_mod.live_window(cal, today),
        "progress": {"reports_locked": len(live.reports), "reports_scored": scored,
                     "reports_pending": len(live.reports) - scored,
                     "reports_upcoming": sum(not u["registered"] for u in upcoming)},
        "models": model_infos(live.scoreboard.keys)})
