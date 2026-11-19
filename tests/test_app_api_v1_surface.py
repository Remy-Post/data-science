"""The implied-move grid when a snapshot file cannot be read (`surface.read_snapshot`, `surface.build_grid`).

One missing, cut-off or corrupt snapshot file must not break the whole surface: that snapshot is unusable for
every ticker of its day and the grid falls back to an older readable snapshot of the same day. When no snapshot
of a day is readable the day's cells are null and say why, and nothing raises. The snapshot files here are tiny
real files (a log CSV and a gzipped chains CSV) written to a temporary folder; only the option arithmetic and the
chain-quality rules, which are not under test, are replaced by fixed answers. Needs only pandas.
"""
from __future__ import annotations

import gzip
import importlib.util
import logging
import math
from datetime import date, datetime, timezone
from pathlib import Path

import pandas as pd
import pytest

from app.api.v1 import surface
from src.live import Snapshot

NOW = datetime(2026, 11, 14, 15, 0, tzinfo=timezone.utc)
DAY = date(2026, 11, 10)                      # a Tuesday: a session; the next session is Wednesday the 11th
EXPIRY = date(2026, 11, 11)
TICKERS = ["AAA", "BBB", "CCC"]
CHAIN_COLUMNS = ["ticker", "root", "expiry", "cp", "strike", "bid", "ask", "theo"]
HAVE_PYDANTIC = importlib.util.find_spec("pydantic") is not None


def write_snapshot(folder: Path, stamp: str, day: date = DAY) -> Snapshot:
    """A readable snapshot named like the collector's (`HHMMSSZ_log.csv`, `HHMMSSZ_chains.csv.gz`)."""
    folder = folder / day.isoformat()
    folder.mkdir(parents=True, exist_ok=True)
    log, chains = folder / f"{stamp}_log.csv", folder / f"{stamp}_chains.csv.gz"
    pd.DataFrame({"ticker": TICKERS, "status": "ok", "iv30": 0.4}).to_csv(log, index=False)
    rows = [{"ticker": t, "root": t, "expiry": EXPIRY.isoformat(), "cp": cp, "strike": 100.0, "bid": 1.0, "ask": 1.1,
             "theo": 1.05} for t in TICKERS for cp in ("C", "P")]
    pd.DataFrame(rows, columns=CHAIN_COLUMNS).to_csv(chains, index=False, compression="gzip")
    start = datetime(day.year, day.month, day.day, int(stamp[:2]), int(stamp[2:4]), int(stamp[4:6]), tzinfo=timezone.utc)
    return Snapshot(start, chains, log)


def cut_off(path: Path) -> None:
    path.write_bytes(path.read_bytes()[:40])


@pytest.fixture
def grid_of(monkeypatch, cal):
    """build_grid() over the given snapshots, with the option arithmetic, the chain-quality rules and the report
    dates replaced by fixed answers (they are not what is tested here)."""
    uni = pd.DataFrame({"ticker": TICKERS, "tech": [1, 0, 1], "company": [f"{t} Inc" for t in TICKERS]})

    def build(*snaps: Snapshot, problems=lambda snap: []) -> dict:
        monkeypatch.setattr(surface, "list_snapshots", lambda: sorted(snaps))
        monkeypatch.setattr(surface, "_snapshot_problems", lambda snap, row, cal, release: problems(snap))
        monkeypatch.setattr(surface, "snapshot_spot", lambda row, cal: (100.0, "close"))
        monkeypatch.setattr(surface, "implied_move", lambda chain, target, spot, t: {
            "implied_move": 0.04, "expiry": EXPIRY, "strike": 100.0, "forward": 100.0})
        monkeypatch.setattr(surface, "reports", lambda *a, **k: {})
        return surface.build_grid(cal, uni, NOW)

    return build


def cells(grid: dict) -> dict:
    return {t["ticker"]: t for t in grid["tickers"]}


# ======================================================================== the grid falls back and says why
def test_a_truncated_newest_chains_file_falls_back_to_the_older_snapshot_of_the_day(tmp_path, grid_of):
    older, newest = write_snapshot(tmp_path, "213000Z"), write_snapshot(tmp_path, "223000Z")
    cut_off(newest.chains)
    grid = grid_of(older, newest)
    for t in TICKERS:
        c = cells(grid)[t]
        assert c["snapshot"] == [older.label] and c["quality"] == ["quotes"]
        assert c["h_norm"] == [0.04] and c["null_reason"] == [None]            # a usable cell has no reason
    assert grid["meta"]["snapshots_used"] == [{"session": DAY.isoformat(), "snapshots": {older.label: len(TICKERS)}}]
    assert grid["meta"]["cells"] == {"total": 3, "quotes": 3, "theo": 0, "null": 0}


def test_a_day_whose_only_snapshot_has_a_missing_log_file_has_null_cells_with_the_reason_and_no_exception(tmp_path, grid_of):
    only = write_snapshot(tmp_path, "213000Z")
    only.log.unlink()
    grid = grid_of(only)
    for t in TICKERS:
        c = cells(grid)[t]
        assert c["h_norm"] == [None] and c["quality"] == [None] and c["snapshot"] == [None]
        assert c["null_reason"] == ["213000Z: unreadable"]                      # the stamp prefix every other reason has
    assert grid["meta"]["cells"] == {"total": 3, "quotes": 0, "theo": 0, "null": 3}
    assert grid["meta"]["snapshots_used"] == [{"session": DAY.isoformat(), "snapshots": {}}]


def test_a_missing_chains_file_counts_the_same_way(tmp_path, grid_of):
    only = write_snapshot(tmp_path, "213000Z")
    only.chains.unlink()
    assert cells(grid_of(only))["AAA"]["null_reason"] == ["213000Z: unreadable"]


def test_when_every_snapshot_of_a_day_is_unreadable_each_is_named_newest_first(tmp_path, grid_of):
    older, newest = write_snapshot(tmp_path, "213000Z"), write_snapshot(tmp_path, "223000Z")
    older.log.unlink()
    cut_off(newest.chains)
    grid = grid_of(older, newest)
    assert cells(grid)["BBB"]["null_reason"] == ["223000Z: unreadable; 213000Z: unreadable"]
    assert cells(grid)["BBB"]["h_norm"] == [None]


def test_an_unreadable_snapshot_of_one_day_does_not_touch_the_other_days(tmp_path, grid_of):
    monday, tuesday = write_snapshot(tmp_path, "213000Z", date(2026, 11, 9)), write_snapshot(tmp_path, "213000Z")
    tuesday.log.unlink()
    grid = grid_of(monday, tuesday)
    assert grid["meta"]["sessions"] == ["2026-11-09", "2026-11-10"]
    c = cells(grid)["AAA"]
    assert c["h_norm"] == [round(0.04 / math.sqrt(2), 6), None]                 # Monday: the expiry is two sessions away
    assert c["null_reason"] == [None, "213000Z: unreadable"]


def test_the_readable_case_is_unchanged_the_newest_snapshot_is_used(tmp_path, grid_of):
    older, newest = write_snapshot(tmp_path, "213000Z"), write_snapshot(tmp_path, "223000Z")
    grid = grid_of(older, newest)
    assert all(cells(grid)[t]["snapshot"] == [newest.label] and cells(grid)[t]["null_reason"] == [None] for t in TICKERS)
    assert grid["meta"]["snapshots_used"] == [{"session": DAY.isoformat(), "snapshots": {newest.label: len(TICKERS)}}]


def test_the_other_reasons_keep_their_format_next_to_the_new_one(tmp_path, grid_of):
    older, newest = write_snapshot(tmp_path, "213000Z"), write_snapshot(tmp_path, "223000Z")
    cut_off(newest.chains)
    grid = grid_of(older, newest, problems=lambda snap: ["stale_chain_older_than_30min"])
    assert cells(grid)["AAA"]["null_reason"] == ["223000Z: unreadable; 213000Z: stale_chain_older_than_30min"]


# ======================================================================== one log line per snapshot, not per ticker
def test_an_unreadable_snapshot_is_logged_once_with_its_file_name_not_once_per_ticker_and_tier(tmp_path, grid_of, caplog):
    older, newest = write_snapshot(tmp_path, "213000Z"), write_snapshot(tmp_path, "223000Z")
    cut_off(newest.chains)
    with caplog.at_level(logging.WARNING, logger=surface.log.name):
        grid_of(older, newest)
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1                                                   # three tickers, two tiers: still one line
    assert "223000Z_chains.csv.gz" in warnings[0].getMessage()
    assert "EOFError" in warnings[0].getMessage()                               # what went wrong, not only where


def test_two_unreadable_snapshots_are_logged_once_each(tmp_path, grid_of, caplog):
    older, newest = write_snapshot(tmp_path, "213000Z"), write_snapshot(tmp_path, "223000Z")
    older.log.unlink()
    newest.log.unlink()
    with caplog.at_level(logging.WARNING, logger=surface.log.name):
        grid_of(older, newest)
    messages = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert len(messages) == 2
    assert sum("213000Z_log.csv" in m for m in messages) == 1 and sum("223000Z_log.csv" in m for m in messages) == 1


# ======================================================================== what a bad file raises
def damaged(kind: str, snap: Snapshot) -> None:
    if kind == "chains missing":
        snap.chains.unlink()
    elif kind == "log missing":
        snap.log.unlink()
    elif kind == "chains cut off":                                  # EOFError
        cut_off(snap.chains)
    elif kind == "chains not gzip":                                 # gzip.BadGzipFile (an OSError)
        snap.chains.write_bytes(b"ticker,root\nAAA,AAA\n")
    elif kind == "chains corrupt in the middle":                    # zlib.error
        raw = bytearray(snap.chains.read_bytes())
        for i in range(12, len(raw) - 8):
            raw[i] = 0xFF
        snap.chains.write_bytes(bytes(raw))
    elif kind == "chains lack a column":                            # ValueError from usecols
        with gzip.open(snap.chains, "wt") as f:
            f.write("ticker,root\nAAA,AAA\n")
    elif kind == "log empty":                                       # pd.errors.EmptyDataError
        snap.log.write_text("")
    elif kind == "log lacks the ticker column":                     # KeyError from drop_duplicates
        snap.log.write_text("status,iv30\nok,0.4\n")
    elif kind == "log is not text":                                 # UnicodeDecodeError, a ValueError
        snap.log.write_bytes(b"\xff\xfe\x00\x80" * 50)
    elif kind == "log has a ragged row":                            # pd.errors.ParserError
        snap.log.write_text("ticker,status\nAAA,ok\nBBB,ok,extra,fields,here\n")
    else:                                                           # pragma: no cover
        raise AssertionError(kind)


KINDS = ["chains missing", "log missing", "chains cut off", "chains not gzip", "chains corrupt in the middle",
         "chains lack a column", "log empty", "log lacks the ticker column", "log is not text", "log has a ragged row"]


@pytest.mark.parametrize("kind", KINDS)
def test_every_way_a_snapshot_file_can_be_bad_makes_the_snapshot_unusable_and_is_logged_once(tmp_path, caplog, kind):
    snap = write_snapshot(tmp_path, "213000Z")
    assert surface.read_snapshot(snap) is not None                              # readable before the damage
    damaged(kind, snap)
    with caplog.at_level(logging.WARNING, logger=surface.log.name):
        assert surface.read_snapshot(snap) is None
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1


def test_a_mistake_in_the_code_is_not_swallowed_as_an_unreadable_file(tmp_path, monkeypatch):
    snap = write_snapshot(tmp_path, "213000Z")

    def broken(*args, **kwargs):
        raise AttributeError("a bug, not a bad file")

    monkeypatch.setattr(surface.pd, "read_csv", broken)
    with pytest.raises(AttributeError):
        surface.read_snapshot(snap)


def test_a_snapshot_is_read_once_per_build_not_once_per_ticker_and_tier(tmp_path, grid_of, monkeypatch):
    older, newest = write_snapshot(tmp_path, "213000Z"), write_snapshot(tmp_path, "223000Z")
    cut_off(newest.chains)
    reads = []
    real = surface.read_snapshot
    monkeypatch.setattr(surface, "read_snapshot", lambda snap: reads.append(snap.label) or real(snap))
    grid_of(older, newest)
    assert sorted(reads) == sorted([older.label, newest.label])                 # the failure is remembered, as a success is


@pytest.mark.skipif(not HAVE_PYDANTIC, reason="pydantic not installed (CI installs requirements.txt only)")
def test_a_grid_with_unreadable_days_still_makes_a_valid_surface_payload(tmp_path, grid_of):
    only = write_snapshot(tmp_path, "213000Z")
    only.log.unlink()
    payload = surface.surface_payload(grid_of(only), NOW, "live")
    assert [t.null_reason for t in payload.tickers] == [["213000Z: unreadable"]] * 3 and payload.meta.cells["null"] == 3
