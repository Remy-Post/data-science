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

from datetime import datetime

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
        "data_as_of": events["release_date_et"].max() if len(events) else None, "tickers": tickers, "n": len(events),
        "date": events["release_date_et"].tolist(),
        "ticker_index": [index[t] for t in events["ticker"]],
        "abs_move": [round(float(v), 6) for v in events["abs_move"]],
        "tech": [tech.get(t, 0) for t in events["ticker"]],
        "split": events["split"].tolist(), "session": events["session"].tolist(),
        "unmeasured": int(unmeasured or 0)})


# ------------------------------------------------------------------------------------ validation
def build_validation(now_utc: datetime | None = None, source: str = "live"):
    from .models import ValidationPayload
    r = data.results_section()
    committed = data.git("log", "-1", "--format=%cI", "--", "reports/tables/validation_results.csv") or None
    return ValidationPayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source,
        "data_as_of": sources.as_date(committed), "split": r["split"],
        "regression": r["regression"], "classification": r["classification"], "tests": r["tests"],
        "class_balance": r["class_balance"], "selected": r["selected"], "figures": r["figures"],
        "per_report_predictions_available": False})


# ------------------------------------------------------------------------------------ health
def build_health(now_utc: datetime | None = None, source: str = "live"):
    from .models import HealthPayload
    h = data.health_section()
    as_of = sources.newest(h["prices"].get("market_last"), *(r["started_utc"] for r in h["snapshots"]),
                           *(r["retrieved_at_utc"] for r in h["provenance"]))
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
