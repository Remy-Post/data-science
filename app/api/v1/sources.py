"""Shared readers for the v1 builders: universe, names, the event table, model descriptions.

Read-only on the committed files. Paths are fixed constants; nothing here builds a path from a
request value.
"""
from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping
from datetime import date, datetime, timezone
from pathlib import Path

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


# ------------------------------------------------------------------------------------ strict reads
def read_strict(path: Path, required: list[str], *, not_null: list[str] | None = None, min_rows: int = 1,
                **kw) -> pd.DataFrame:
    """Read a CSV the live payload depends on, or raise.

    V0 treats a missing or half-written file as an empty section; here that would silently change
    the numbers (a truncated filings file turns Cisco back into its calendar day), so any problem
    raises and the cache keeps serving the last good payload. A file is rejected when it is
    missing, empty, not parseable, lacks a required column, does not end with a newline (cut off
    mid-row), has fewer than `min_rows` data rows (a header-only file is not a valid list), or has a
    null in a `not_null` column. Callers that can tolerate a few bad rows leave `not_null` empty
    and drop them themselves (`live.load_filings`).
    """
    raw = path.read_bytes()                       # FileNotFoundError / PermissionError propagate
    if not raw.strip():
        raise ValueError(f"{path.name} is empty")
    if not raw.endswith(b"\n"):
        raise ValueError(f"{path.name} does not end with a newline (cut off?)")
    df = pd.read_csv(path, **kw)
    missing = [c for c in required if c not in df.columns]
    if missing:
        raise ValueError(f"{path.name} lacks columns {missing}")
    if len(df) < min_rows:
        raise ValueError(f"{path.name} has {len(df)} data rows (at least {min_rows} expected)")
    for c in not_null or []:
        if df[c].isna().any():
            raise ValueError(f"{path.name} has empty {c} values (cut off?)")
    return df


ROW_DROP_LIMIT = 0.9      # an append-only list with fewer unique ids than this share of the last good count is broken
RECORD = "row-counts.json"
RECORD_VERSION = 2        # 2: `n` counts unique ids. A record without a version is older: its ids are checked, its counts are not
RESET_HINT = ("Repair the input file first (git history has its last good copy). Only if the loss is intended, "
              f"delete {RECORD} in this checkout's cache folder (`python -m app.api.v1.paths` prints it) and rebuild.")
log = logging.getLogger(__name__)


def _record_path() -> Path:
    from .paths import cache_dir
    return cache_dir() / RECORD


def load_record(quiet: bool = False) -> dict:
    """The record of the last good build, or {} when there is none or it cannot be read as JSON.

    An unreadable file is logged (once per call: a build loads the record once and hands it to every
    guard) and the guard has nothing to compare with until the next good build rewrites the record.
    `quiet` (the writer, which is about to replace the record) does not log.
    """
    path = _record_path()
    try:
        text = path.read_text()
    except OSError:
        return {}                                           # first run: no record yet
    try:
        rec = json.loads(text)
        if isinstance(rec, dict):
            return rec
        raise ValueError("not a JSON object")
    except ValueError as e:
        if not quiet:
            log.warning("%s is unusable (%s): the row guard is off until the next good build rewrites it", RECORD, e)
        return {}


def _entry(record: dict, name: str):
    """(ids, n) of the record's entry for `name`, ids parsed before n; (None, None) when there is no entry.
    A present entry that cannot be read raises ValueError with the reset hint: guessing would let a real
    loss pass and be written into the next record."""
    if name not in record or name == "version":
        return None, None
    rec = record[name]

    def unusable(why: str):
        return ValueError(f"{RECORD} has an unusable entry for {name} ({why}). {RESET_HINT}")

    if isinstance(rec, int) and not isinstance(rec, bool):   # an old bare count: nothing to compare but the count
        return [], rec
    if not isinstance(rec, dict):
        raise unusable("not an object")
    ids = rec.get("ids", [])
    if not isinstance(ids, list) or not all(isinstance(i, (str, int)) and not isinstance(i, bool) for i in ids):
        raise unusable("ids must be a list of strings")
    return ids, rec.get("n")


def recorded_ids(name: str, record: dict | None = None) -> set[str]:
    """The ids of `name` in the last good record (empty when there is none or its entry is unusable)."""
    try:
        ids, _ = _entry(load_record() if record is None else record, name)
    except ValueError:
        return set()
    return set(map(str, ids or []))


def recorded_dates(name: str, record: dict | None = None) -> dict[str, str]:
    """id -> YYYY-MM-DD of the recorded ids that carry a date (the day the row was accepted, or for an id
    carried while its row is damaged, when it was first carried). Empty when the entry has no dates (an
    older record) or they are unusable: an id without a date is treated as recent, never as old."""
    record = load_record() if record is None else record
    rec = record.get(name) if name != "version" else None
    dates = rec.get("dates") if isinstance(rec, dict) else None
    if not isinstance(dates, dict):
        return {}
    return {str(k): v for k, v in dates.items() if isinstance(v, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", v)}


def guard_rows(name: str, n: int, ids=(), record: dict | None = None, rows: int | None = None) -> None:
    """Raise when the append-only input `name` (predictions, filings) has lost rows since the last good
    payload, whatever its header says. `n` is the number of UNIQUE ids in the input (duplicate rows do
    not count twice) and `ids` the ids present. Against the record of the last good build:
      * every recorded id (a prediction id, a recent filing's accession number) must still be present,
        so slow losses (34 -> 31 -> 30 -> 29) are caught at the first missing id; this runs first, before
        the recorded count is even parsed;
      * the unique-id count must not fall below 90 % of the recorded count. A record without a `version`
        (written before `n` counted unique ids) is checked by ids only, since its count may be of raw rows;
        the next good build rewrites it. An entry that is a bare count (the oldest format, no ids at all)
        counted raw rows, so what is compared with 90 % of it is the larger of the unique ids and `rows`
        (the number of raw rows in the input, which callers pass); a negative count is unusable.
    Growth always passes. The record belongs to this checkout (`paths.cache_dir`). A record entry that
    cannot be read raises, with the reset hint; a file that is not JSON is logged by `load_record`.
    `record` is the loaded record (a build loads it once); None loads it here.
    """
    record = load_record() if record is None else record
    rec_ids, last = _entry(record, name)
    if rec_ids is None:
        return
    missing = sorted(set(map(str, rec_ids)) - set(map(str, ids)))
    if missing:
        raise ValueError(f"{name}: {len(missing)} id(s) of the last good payload are gone (e.g. "
                         f"{', '.join(missing[:3])}). {RESET_HINT}")
    if not isinstance(record.get(name), dict):              # a bare count (the oldest format): it counted raw rows
        if last < 0:
            raise ValueError(f"{RECORD} has an unusable count for {name}. {RESET_HINT}")
        seen = max(n, rows or 0)
        if last and seen < ROW_DROP_LIMIT * last:
            raise ValueError(f"{name} has {seen} rows, down from {last} at the last good payload. {RESET_HINT}")
        return
    if record.get("version") != RECORD_VERSION:
        return                                              # old format (no version): ids only
    if isinstance(last, bool) or not isinstance(last, int) or last < 0:
        raise ValueError(f"{RECORD} has an unusable count for {name}. {RESET_HINT}")
    if last and n < ROW_DROP_LIMIT * last:
        raise ValueError(f"{name} has {n} unique ids, down from {last} at the last good payload. {RESET_HINT}")


def record_rows(counts: dict[str, tuple[int, list[str] | Mapping[str, str]]]) -> None:
    """Remember, per input, its unique-id count and the ids to keep (best effort: a cache problem is no failure).
    `ids` may be a mapping id -> YYYY-MM-DD, which is then recorded as the entry's `dates` (the filings use
    it to let an id age out). Always written in the current format, which also migrates an older record."""
    from . import paths
    path = _record_path()
    try:
        old = {k: v for k, v in load_record(quiet=True).items() if k != "version" and k not in counts}
        paths.touch()
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps({"version": RECORD_VERSION, **old,
                                   **{k: _entry_json(n, ids) for k, (n, ids) in counts.items()}}))
        tmp.replace(path)
    except OSError:
        pass


def _entry_json(n: int, ids) -> dict:
    out = {"n": int(n), "ids": sorted(set(map(str, ids)))}
    if isinstance(ids, Mapping):
        out["dates"] = {str(i): str(ids[i]) for i in sorted(ids, key=str)}
    return out


def tickers_with_8k_history() -> set[str]:
    """Tickers that file 8-Ks according to the project's own data: they appear in
    data/processed/events.csv or in the Item 2.02 filing list. Companies that never do (the
    universe's foreign names) cannot be confirmed by an SEC 8-K."""
    from src.config import SEC_FILINGS
    out: set[str] = set()
    ev = data.read_csv(PROCESSED / "events.csv", usecols=["ticker"])
    if ev is not None:
        out |= set(ev["ticker"])
    f = data.read_csv(SEC_FILINGS, dtype=str, usecols=["tickers"])
    if f is not None:
        for s in f["tickers"].dropna():
            out |= set(re.split(r"[\s,;]+", s.strip()))
    return out


def as_date(value) -> date | None:
    """Leading YYYY-MM-DD of a date, timestamp or ISO string; None for anything else."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    m = re.match(r"\d{4}-\d{2}-\d{2}", str(value))
    return date.fromisoformat(m.group(0)) if m else None


def newest(*values) -> date | None:
    """The latest of several dates/timestamps (None entries ignored)."""
    ds = [d for d in (as_date(v) for v in values) if d is not None]
    return max(ds) if ds else None


# ------------------------------------------------------------------------------------ provenance
def provenance(path: Path | None = None) -> list[dict]:
    """The data ledger (`data/_provenance.csv`) summed up per dataset, newest first.

    The ledger has one row per pull, and a dataset pulled file by file (daily prices, earnings histories) has one
    row per file: the latest row alone is one file's length, not the dataset's. Per dataset: `files` is the number
    of distinct paths, `rows` the sum of the newest row of each path (a path's later pull replaces its earlier one;
    null when no row says), `retrieved_at_utc` and `source` those of the newest row. A dataset with no path column
    is one file.
    """
    ledger = data.read_csv(path or data.PROVENANCE)
    if ledger is None or not {"dataset", "retrieved_at_utc"} <= set(ledger.columns):
        return []
    ledger = ledger.sort_values("retrieved_at_utc", kind="stable")
    out = []
    for dataset, rows in ledger.groupby("dataset", sort=False):
        paths = rows["path"] if "path" in rows else pd.Series([None] * len(rows), index=rows.index)
        keyed = rows.assign(_path=paths.fillna("").astype(str))
        newest_per_file = keyed.drop_duplicates("_path", keep="last")
        counts = pd.to_numeric(newest_per_file["rows"], errors="coerce") if "rows" in newest_per_file else pd.Series(dtype=float)
        newest = keyed.iloc[-1]
        out.append({"dataset": str(dataset), "retrieved_at_utc": str(newest["retrieved_at_utc"]),
                    "source": data.clean(newest.get("source")), "files": int(len(newest_per_file)),
                    "rows": None if counts.notna().sum() == 0 else int(counts.sum())})
    return sorted(out, key=lambda r: r["retrieved_at_utc"], reverse=True)


def events_timing_checked(processed: Path | None = None) -> int | None:
    """How many events had a report time from both the SEC and Alpha Vantage (`events_summary.json`, as built)."""
    try:
        value = json.loads(((processed or PROCESSED) / "events_summary.json").read_text()).get("timing_checked")
    except (OSError, ValueError, AttributeError):
        return None
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None
