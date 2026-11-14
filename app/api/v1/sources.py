"""Shared readers for the v1 builders: universe, names, the event table, model descriptions.

Read-only on the committed files. Paths are fixed constants; nothing here builds a path from a
request value.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone

import pandas as pd

from src.config import CONFIG, PROCESSED
from src.features import assign_split

from .. import data

TABLES = data.TABLES

# Plain names for the predictors (B0 = baseline, v0 = the frozen linear model, implied = options).
MODEL_TEXT = {
    "B0": ("Own history (B0)", "baseline",
           "Each stock's own typical past earnings-day move: the average of its last 8 earnings-day moves."),
    "v0": ("Linear model (v0)", "model",
           "A linear model of past moves, volatility and report session, frozen on 2026-11-04."),
    "implied": ("Options market", "market",
                "The move priced into options before the report."),
}


def now_utc_str(now: datetime | None = None) -> str:
    return (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")


def universe() -> pd.DataFrame:
    """config/universe.csv with a boolean `tech` (Nasdaq-100 Technology member)."""
    uni = data.read_csv(CONFIG / "universe.csv")
    if uni is None:
        raise FileNotFoundError("config/universe.csv")
    uni = uni.copy()
    uni["tech"] = uni["in_ndxt_2026_05_01"].fillna(0).astype(int).astype(bool)
    return uni


def names() -> dict[str, str]:
    uni = universe()
    return dict(zip(uni["ticker"], uni["company"]))


def event_table() -> tuple[pd.DataFrame, int]:
    """Events joined to their labels, clean moves only, with the chronological split.

    Returns (table, unmeasured). Columns used: ticker, release_date_et, reaction_day, session,
    move, abs_move, sigma20, split. Descriptive moves only: no model output of any kind.
    """
    ev = data.read_csv(PROCESSED / "events.csv", usecols=["event_id", "ticker", "release_date_et", "reaction_day", "session"])
    lb = data.read_csv(PROCESSED / "labels.csv", usecols=["event_id", "label_status", "move", "abs_move", "sigma20"])
    if ev is None or lb is None:
        raise FileNotFoundError("data/processed/events.csv or labels.csv")
    t = ev.merge(lb, on="event_id", how="left", validate="one_to_one")
    ok = t["label_status"].eq("ok") & t["abs_move"].notna()
    t = t[ok].copy()
    t["split"] = assign_split(t["release_date_et"]).values
    t = t.sort_values(["release_date_et", "ticker"], kind="stable").reset_index(drop=True)
    return t, int((~ok).sum())


def model_version_date(version: str | None) -> str | None:
    m = re.search(r"(\d{4}-\d{2}-\d{2})$", version or "")
    return m.group(1) if m else None
