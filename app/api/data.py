"""Everything the web app shows, assembled from the committed files (read-only, no network).

`snapshot()` returns one JSON-ready dict with four sections:
  live     the pre-registered predictions per report, with the realized move once the
           reaction-day bar is in, and the reports still to come in the live window
  results  the validation tables written by `python -m src.evaluate` (never the test set)
  health   freshness of every input: prices, Alpha Vantage histories, option snapshots,
           the scheduled jobs (from their commits), and whether data/processed needs a rebuild
  meta     when and from which commit it was built

The same dict is served live by `app.api.server` and pushed as a static file
(`python -m app.api.publish`) for when the Mac is offline. Nothing here writes to the repository.

The realized move here is the raw adjusted close-to-close move |adj_close(reaction day) /
adj_close(pre-close day) - 1| (src.labels `abs_move`), for display only: the official live scoring
(earliest `created_at_utc` per prediction, implied move from `evaluation_implied_move`) is the
scorer's job, not the dashboard's.
"""
from __future__ import annotations

import json
import math
import subprocess
from datetime import date, datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

from src.config import CONFIG, FIGURES, PROCESSED, ROOT
from src.live import LIVE_END, LIVE_START, PREDICTIONS
from src.tradingcal import TradingCalendar

TABLES = ROOT / "reports" / "tables"
AV_DIR = ROOT / "data" / "raw" / "earnings_av"
PRICES_DIR = ROOT / "data" / "raw" / "prices" / "tiingo"
OPTIONS_DIR = ROOT / "data" / "live" / "options"
PROVENANCE = ROOT / "data" / "_provenance.csv"

FIGURE_TITLES = {
    "validation_pred_vs_actual": "Predicted vs actual move, validation",
    "validation_error_distributions": "Absolute error by model, validation",
    "validation_roc": "Big-move ROC curves, validation",
    "validation_confusion_matrix": "Big-move confusion matrix, validation",
    "tech_vs_nontech": "Earnings-day moves, tech vs non-tech",
    "kmeans_elbow": "k-means elbow",
    "kmeans_cluster_profiles": "k-means cluster profiles",
}
ET = ZoneInfo("America/New_York")
BOT_SUBJECTS = {"options-snapshot": "options snapshot", "daily-data": "daily-data", "sec-collect": "sec"}


# ------------------------------------------------------------------------------------ helpers
def clean(value):
    """JSON-safe scalars: NaN/inf -> None, numpy and pandas types -> Python."""
    if value is None:
        return None
    if isinstance(value, float):
        return None if math.isnan(value) or math.isinf(value) else value
    if isinstance(value, (pd.Timestamp, datetime, date)):
        return value.isoformat()[:10] if isinstance(value, date) and not isinstance(value, datetime) else value.isoformat()
    if hasattr(value, "item"):          # numpy scalar
        return clean(value.item())
    return value


def records(df: pd.DataFrame, columns: list[str] | None = None) -> list[dict]:
    df = df if columns is None else df[[c for c in columns if c in df.columns]]
    return [{k: clean(v) for k, v in row.items()} for row in df.to_dict("records")]


def read_csv(path: Path, **kw) -> pd.DataFrame | None:
    try:
        return pd.read_csv(path, **kw)
    except (FileNotFoundError, pd.errors.EmptyDataError, pd.errors.ParserError, UnicodeDecodeError):
        return None     # missing, empty or half-written: that section shows empty


def git(*args: str) -> str:
    try:
        return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, timeout=10,
                              check=True).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


# ------------------------------------------------------------------------------------ live
def dedupe_predictions(pred: pd.DataFrame) -> pd.DataFrame:
    """One row per prediction_id: the earliest `created_at_utc` counts (README live rules)."""
    return (pred.sort_values("created_at_utc", kind="stable")
            .drop_duplicates("prediction_id", keep="first").reset_index(drop=True))


class Closes:
    """Adjusted closes per ticker, read once."""

    def __init__(self, prices_dir: Path = PRICES_DIR):
        self.dir, self.cache = prices_dir, {}

    def get(self, ticker: str) -> pd.Series | None:
        if ticker not in self.cache:
            p = read_csv(self.dir / f"{ticker}.csv.gz", usecols=["date", "adjClose"], parse_dates=["date"])
            self.cache[ticker] = None if p is None else p.drop_duplicates("date", keep="last").set_index("date")["adjClose"]
        return self.cache[ticker]


def realized_move(ticker: str, reaction_day: str, cal: TradingCalendar, closes: Closes) -> float | None:
    s = closes.get(ticker)
    if s is None:
        return None
    try:
        rd = date.fromisoformat(str(reaction_day)[:10])
        pc = cal.pre_close_day(rd)
    except ValueError:
        return None
    a, b = s.get(pd.Timestamp(rd)), s.get(pd.Timestamp(pc))
    if a is None or b is None or not b:
        return None
    return abs(float(a) / float(b) - 1)


def live_events(pred: pd.DataFrame, cal: TradingCalendar, closes: Closes,
                market: date | None = None) -> list[dict]:
    """One row per report: each model's prediction, the implied move at prediction, the realized move."""
    if pred.empty:
        return []
    keys = ["ticker", "report_date", "expected_session", "expected_reaction_day"]
    out = []
    for k, g in pred.groupby(keys, sort=False):
        row = dict(zip(keys, k))
        first = g.sort_values("created_at_utc").iloc[0]
        row["implied"] = clean(first["implied_move_at_prediction"])
        row["asof_close_date"] = clean(first["asof_close_date"])
        row["registered_at_utc"] = clean(first["created_at_utc"])
        row["predictions"] = {m: clean(v) for m, v in g.groupby("model")["predicted_abs_move"].first().items()}
        row["big_move"] = {m: clean(v) for m, v in g.groupby("model")["predicted_big_move"].first().items()}
        row["notes"] = "; ".join(sorted({str(n) for n in g["notes"].dropna() if str(n)}))
        row["realized"] = realized_move(row["ticker"], row["expected_reaction_day"], cal, closes)
        if row["realized"] is not None:
            row["status"] = "scored"
        elif market and str(row["expected_reaction_day"]) <= market.isoformat():
            row["status"] = "bar missing"      # the market closed that day; the company file lags
        else:
            row["status"] = "pending"
        out.append(row)
    return sorted(out, key=lambda r: (r["report_date"], r["ticker"]), reverse=True)


def live_scores(events: list[dict], models: list[str]) -> dict:
    """Mean absolute error so far, on the reports whose realized move is in (display only)."""
    done = [e for e in events if e["realized"] is not None]
    score = {"n_scored": len(done), "n_registered": len(events), "mae": {}}
    for m in models:
        errs = [abs(e["predictions"][m] - e["realized"]) for e in done if e["predictions"].get(m) is not None]
        score["mae"][m] = sum(errs) / len(errs) if errs else None
    errs = [abs(e["implied"] - e["realized"]) for e in done if e["implied"] is not None]
    score["mae"]["implied"] = sum(errs) / len(errs) if errs else None
    return score


def upcoming(cal: TradingCalendar, today: date, registered: set[tuple[str, str]], limit: int = 40) -> list[dict]:
    """Universe reports from today to the end of the live window (newest Alpha Vantage calendar)."""
    from src.live import build_av_events, live_calendar
    events = read_csv(PROCESSED / "events.csv")
    uni = read_csv(CONFIG / "universe.csv")
    if events is None or uni is None:
        return []
    try:
        no_8k = sorted(set(uni["ticker"]) - set(events["ticker"]))
        c = live_calendar(cal, events, build_av_events(no_8k, cal))
    except (FileNotFoundError, ValueError):
        return []
    c = c[c["report_date"] >= today].head(limit)
    rows = records(c, ["ticker", "report_date", "expected_session", "session_source", "expected_reaction_day"])
    for r in rows:
        r["registered"] = (r["ticker"], r["report_date"]) in registered
    return rows


def live_section(cal: TradingCalendar, today: date) -> dict:
    pred = read_csv(PREDICTIONS)
    pred = dedupe_predictions(pred) if pred is not None and not pred.empty else pd.DataFrame(
        columns=["prediction_id", "created_at_utc", "model", "ticker", "report_date"])
    models = list(dict.fromkeys(pred["model"])) if "model" in pred else []
    events = live_events(pred, cal, Closes(), market_last()) if len(pred) else []
    window = [d for d in cal.sessions if LIVE_START <= d <= LIVE_END]
    return {
        "window": {"start": LIVE_START.isoformat(), "end": LIVE_END.isoformat(), "today": today.isoformat(),
                   "sessions": len(window), "sessions_done": sum(d < today for d in window)},
        "models": models,
        "score": live_scores(events, models),
        "events": events,
        "upcoming": upcoming(cal, today, {(e["ticker"], e["report_date"]) for e in events}),
    }


# ------------------------------------------------------------------------------------ results
def results_section() -> dict:
    reg = read_csv(TABLES / "validation_results.csv")
    clf = read_csv(TABLES / "validation_classification.csv")
    tests = read_csv(TABLES / "validation_hypothesis_tests.csv")
    balance = read_csv(TABLES / "class_balance.csv")
    specs = None
    try:
        specs = json.loads((TABLES / "selected_specs.json").read_text())
    except (OSError, ValueError):               # missing, or caught while being rewritten
        specs = None
    figures = [{"name": p.stem, "title": FIGURE_TITLES.get(p.stem, p.stem.replace("_", " ")), "file": p.name}
               for p in sorted(FIGURES.glob("*.png"), key=lambda p: list(FIGURE_TITLES).index(p.stem)
                               if p.stem in FIGURE_TITLES else 99)]
    return {
        "split": "validation (2022-2023); the test set is never read here",
        "regression": [] if reg is None else records(
            reg, ["model", "family", "feature_set", "n", "mae", "rmse", "r2", "pct_mae_vs_b0", "share_beats_b0", "t_p"]),
        "classification": [] if clf is None else records(
            clf, ["model", "family", "feature_set", "n", "accuracy", "precision", "recall", "f1", "roc_auc"]),
        "tests": [] if tests is None else records(
            tests, ["family", "test", "comparison", "n", "mean_diff", "p_value", "p_holm", "effect_size_name",
                    "effect_size", "note"]),
        "class_balance": [] if balance is None else records(balance),
        "selected": specs,
        "figures": figures,
    }


# ------------------------------------------------------------------------------------ health
def market_last() -> date | None:
    """Last date in the QQQ price file: the newest bar any company file can have."""
    d = read_csv(PRICES_DIR / "QQQ.csv.gz", usecols=["date"])
    return None if d is None or d.empty else date.fromisoformat(str(d["date"].max())[:10])


def price_freshness(market_last: date | None) -> dict:
    lasts = {}
    for p in sorted(PRICES_DIR.glob("*.csv.gz")):
        d = read_csv(p, usecols=["date"])
        if d is not None and len(d):
            lasts[p.name.removesuffix(".csv.gz")] = str(d["date"].max())[:10]
    by_date: dict[str, int] = {}
    for d in lasts.values():
        by_date[d] = by_date.get(d, 0) + 1
    # Only reporters are refreshed daily (Tiingo budget); a file a day behind is normal.
    # Flag files more than 5 sessions behind (delisted, no longer traded, or a failed pull).
    cutoff = (pd.Timestamp(market_last) - pd.offsets.BDay(5)).date().isoformat() if market_last else ""
    old = sorted((t for t, d in lasts.items() if d < cutoff), key=lambda t: lasts[t])
    return {"files": len(lasts), "market_last": None if market_last is None else market_last.isoformat(),
            "by_last_date": dict(sorted(by_date.items(), reverse=True)),
            "old": [{"ticker": t, "last": lasts[t]} for t in old]}


def av_coverage() -> dict:
    uni = read_csv(CONFIG / "universe.csv")
    tickers = set() if uni is None else set(uni["ticker"])
    have = {p.stem for p in AV_DIR.glob("*.json")} & tickers
    calendars = sorted(p.name for p in AV_DIR.glob("calendar_*.csv"))
    return {"have": len(have), "universe": len(tickers), "missing": sorted(tickers - have),
            "newest_calendar": calendars[-1] if calendars else None}


def snapshot_runs(limit: int = 12) -> list[dict]:
    runs = []
    for log in sorted(OPTIONS_DIR.glob("*/*_log.csv"), reverse=True)[:limit + 4]:
        df = read_csv(log, usecols=["run_id", "trigger", "collected_at_utc", "status"])
        if df is None or df.empty:
            continue
        runs.append({"run_id": str(df["run_id"].iloc[0]), "trigger": str(df["trigger"].iloc[0]),
                     "started_utc": str(df["collected_at_utc"].min()), "ok": int((df["status"] == "ok").sum()),
                     "total": len(df), "folder": log.parent.name})
    # Folders are ET dates, so a run after 00:00 UTC sits before the day's earlier runs: sort by time.
    return sorted(runs, key=lambda r: r["started_utc"], reverse=True)[:limit]


def bot_runs(days: int = 10) -> dict:
    """The newest commit of each scheduled job (their commits are the run record)."""
    lines = git("log", f"--since={days} days ago", "--format=%h%x09%cI%x09%s", "origin/main").splitlines() \
        or git("log", f"--since={days} days ago", "--format=%h%x09%cI%x09%s").splitlines()
    out = {}
    for line in lines:
        sha, when, subject = (line.split("\t", 2) + ["", ""])[:3]
        for job, prefix in BOT_SUBJECTS.items():
            if job not in out and subject.startswith(prefix):
                out[job] = {"sha": sha, "committed": when, "subject": subject}
    return out


def processed_stale() -> list[str]:
    """Tickers whose Alpha Vantage history arrived after data/processed was built (same rule as the parity test)."""
    table = read_csv(PROCESSED / "model_table.csv", usecols=["ticker", "fiscal_q"])
    if table is None:
        return []
    from src.features import load_fye_months
    fye = load_fye_months(sorted(table["ticker"].unique()))
    empty = table.groupby("ticker")["fiscal_q"].apply(lambda s: s.isna().all())
    return sorted(t for t in fye if empty.get(t, False))


def health_section() -> dict:
    summary = {}
    try:
        s = json.loads((PROCESSED / "events_summary.json").read_text())
        summary = {k: s.get(k) for k in ("filings", "events", "companies", "timing_agree_rate", "session_counts")}
    except (OSError, ValueError, AttributeError):
        pass
    prov = read_csv(PROVENANCE)
    latest = [] if prov is None else records(
        prov.sort_values("retrieved_at_utc").drop_duplicates("dataset", keep="last")
        .sort_values("retrieved_at_utc", ascending=False), ["dataset", "retrieved_at_utc", "source", "rows"])
    stale = processed_stale()
    return {
        "events": summary,
        "prices": price_freshness(market_last()),
        "alpha_vantage": av_coverage(),
        "snapshots": snapshot_runs(),
        "jobs": bot_runs(),
        "processed": {"rebuild_needed": bool(stale), "stale_tickers": stale},
        "provenance": latest,
    }


# ------------------------------------------------------------------------------------ all
def snapshot(now_utc: datetime | None = None) -> dict:
    now_utc = now_utc or datetime.now(timezone.utc)
    cal = TradingCalendar.from_prices()
    today = now_utc.astimezone(ET).date()
    head = git("log", "-1", "--format=%h%x09%cI%x09%s").split("\t")
    return {
        "meta": {"generated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                 "commit": dict(zip(["sha", "committed", "subject"], head)) if len(head) == 3 else None},
        "live": live_section(cal, today),
        "results": results_section(),
        "health": health_section(),
    }

