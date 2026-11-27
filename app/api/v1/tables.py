"""`/api/v1/events`, `/api/v1/validation`, `/api/v1/health` and `/api/v1/meta`.

events      the full event field in columnar form. Moves are descriptive and shown for every split;
            there is no model prediction or error here, for any split.
validation  the tables V0 serves (validation split only, `app.api.data.results_section`). src.evaluate
            writes summary tables only, not per-report validation predictions, so none are shown.
health      the V0 health section (`app.api.data.health_section`), with its `jobs` replaced by each job's
            recent runs and schedule and `processed.table_present` added (`pipeline`).
meta        generated time, commit, live-window progress and the plain names of the predictors.

Needs only pandas; the pydantic models are imported inside the builders.
"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from src.config import ROOT
from src.live import LIVE_MODELS
from src.tradingcal import TradingCalendar

from .. import data
from . import live as live_mod
from . import pipeline, sources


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


MODELS_DIR = ROOT / "models"            # the frozen artifacts: <version>.json beside <version>.joblib
SPEC_KEYS = ("family", "feature_set", "params", "target", "winsorize", "pca")


def _same_spec(chosen: dict, frozen: dict) -> bool:
    """True when every key of the frozen model's spec has the same value in the selected spec.

    The frozen artifact predates the method trim and carries `log_target: false`; the trimmed specs no
    longer have that key, and false is what they mean, so a false `log_target` is ignored (a true one,
    which no trimmed spec can match, still fails)."""
    frozen = {k: v for k, v in frozen.items() if not (k == "log_target" and v is False)}
    return all(k in chosen and chosen[k] == v for k, v in frozen.items())


def _frozen_row(artifact: dict, regression: list[dict], selected: dict) -> str | None:
    """The validation row that describes a frozen model, or None.

    The artifact (`models/<version>.json`, written by `src.models freeze`) names its `label` and its `spec`.
    The row is the one called `label`; when no row has that name, the one row whose selected spec
    (`reports/tables/selected_specs.json`) equals the artifact's spec. Either way it must really describe the
    same model: its family and feature set equal the artifact's and the selected spec on file for it equals
    the artifact's spec in every key. A spec that was changed after the freeze, a row with no selected spec
    (or no selected_specs.json) to check it against, and an artifact whose label is not a string all give
    None: what cannot be verified is not derived."""
    spec = artifact.get("spec")
    label = artifact.get("label")
    if not isinstance(spec, dict) or not isinstance(label, str):
        return None
    rows = {r["model"]: r for r in regression}
    if label in rows:
        names = [label]
    else:
        names = [m for m in rows if isinstance(selected.get(m), dict) and _same_spec(selected[m], spec)]
    if len(names) != 1:
        return None
    name = names[0]
    row = rows[name]
    if row.get("family") != spec.get("family") or row.get("feature_set") != spec.get("feature_set"):
        return None
    if not isinstance(selected.get(name), dict) or not _same_spec(selected[name], spec):
        return None
    return name


def _baseline_row(key: str, version: str, regression: list[dict]) -> str | None:
    """The validation row of a live model that has no frozen artifact (the baseline, recomputed from each
    stock's own history): the one row whose model id or family is the live key or the version's name
    (`b0-2026-11-04` -> `b0`), ignoring case. None when there is not exactly one."""
    wanted = {key.lower(), re.sub(r"-\d{4}-\d{2}-\d{2}$", "", version).lower()}
    names = [r["model"] for r in regression
             if str(r["model"]).lower() in wanted or str(r.get("family")).lower() in wanted]
    return names[0] if len(names) == 1 else None


def live_model_rows(regression: list[dict], selected: dict | None, models_dir: Path | None = None,
                    live_models=None) -> tuple[dict[str, str], set[str]]:
    """(rows, frozen): which validation row each live model corresponds to, and which rows belong to a
    model frozen for the live test.

    `rows` maps a live model id ('B0', 'v0') to a `model` of `regression`; a model whose row cannot be
    derived is left out. `frozen` holds the rows of the live models that have a frozen artifact in
    `models/` (the baseline has none, so it is not in it). Everything is read from the project's own files,
    never from hard-coded names: see `_frozen_row` and `_baseline_row`."""
    models_dir = MODELS_DIR if models_dir is None else models_dir
    live_models = LIVE_MODELS if live_models is None else live_models
    chosen = (selected or {}).get("regression")
    chosen = chosen if isinstance(chosen, dict) else {}
    rows: dict[str, str] = {}
    frozen: set[str] = set()
    for key, version in live_models:
        try:
            artifact = json.loads((models_dir / f"{version}.json").read_text())
        except (OSError, ValueError):
            artifact = None
        if isinstance(artifact, dict):
            row = _frozen_row(artifact, regression, chosen)
            if row is not None:
                frozen.add(row)
        else:
            row = _baseline_row(key, version, regression)
        if row is not None:
            rows[key] = row
    return rows, frozen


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
    rows, frozen = live_model_rows(r["regression"], r["selected"])
    r = {**r, "tests": tests, "regression": [{**x, "frozen_for_live_test": x["model"] in frozen} for x in r["regression"]]}
    committed = val["reaction_day"].max() if len(val) else None
    return ValidationPayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source,
        "data_as_of": committed, "split": r["split"],
        "regression": r["regression"], "classification": r["classification"], "tests": r["tests"],
        "class_balance": r["class_balance"], "selected": r["selected"], "figures": r["figures"],
        "live_model_rows": rows or None, "per_report_predictions_available": False})


# ------------------------------------------------------------------------------------ health
def build_health(now_utc: datetime | None = None, source: str = "live"):
    from .models import HealthPayload
    h = data.health_section()
    as_of = h["prices"].get("market_last")                 # the last trading session with a price bar
    events = {"filings": None, "events": None, "companies": None, "timing_agree_rate": None,
              "session_counts": None, **(h["events"] or {}), "timing_checked": sources.events_timing_checked()}
    now = now_utc or datetime.now(data.timezone.utc)
    return HealthPayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source, "data_as_of": as_of,
        **{**h, "events": events, "jobs": pipeline.jobs(now),                 # V0's newest-commit-only jobs are replaced
           "provenance": sources.provenance(),                                # summed per dataset, not the latest row
           "processed": {**h["processed"], "table_present": pipeline.table_present()}}})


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
    upcoming = live_mod.upcoming_rows(cal, today, registered, names)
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
