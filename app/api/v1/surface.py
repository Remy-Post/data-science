"""`/api/v1/surface`: the implied-move grid, ticker x session, from the Cboe snapshots.

A port of design/3d/surface/build_grid.py (same rules, no printing, no file written). Read-only on
the repository data. The grid is expensive to build (about 4 s), so it is rebuilt only when its inputs
change (`fingerprint`): the router keeps it in memory, and `cached_grid` also keeps the last one on
disk under `cache_dir()` (never in the repository) so a restart or a publish run does not
rebuild it either.

Height definition (one value per ticker per trading session, as of that session's close):
  h_raw  = ATM straddle mid / put-call-parity forward (src.live.implied_move: the project's own
           arithmetic and quote-quality rules) for the FRONT expiry that is at least one trading
           session after the snapshot's session (an option expiring on the snapshot day has
           already expired by the post-close runs, and is skipped for in-session runs too so
           every cell means "the move priced in from this close onward").
  dte    = trading sessions from the snapshot's session to that expiry (1 = expires next session).
  h_norm = h_raw / sqrt(dte): the implied move per trading day. Weekly expiries make h_raw a
           sawtooth; dividing by sqrt(dte) removes it for ordinary diffusion. An earnings jump
           inside the expiry window does not scale with time, so h_norm still rises as a report
           approaches and falls back once it is out.
Snapshot choice per (ticker, session): the session's newest snapshot whose chain passes
src.live._snapshot_problems (status ok, not stale, not a chain Cboe regenerated before the open);
older snapshots of the same session are fallbacks (the "last good snapshot per session"). A snapshot whose log
or chains file cannot be read (missing, cut off, corrupt: `read_snapshot`) is unusable for every ticker that day:
it is logged once, skipped, and named in the reasons of the cells it leaves null ("<file stamp>: unreadable").

Two quality tiers, recorded per cell in `quality`:
  "quotes"  the project's rule: the ATM strike has two-sided quotes with a spread <= 50% of mid on
            both legs, and the strike used is within 1.5% of the forward.
  "theo"    the scheduled runs arrive hours after the close, when many quotes have widened past the
            spread limit. Then Cboe's own theoretical values (`theo`) for the call and the put at
            the strike closest to the spot are used instead, with the same arithmetic.
Nothing is interpolated: a cell with neither is null, with the reason in `null_reason`.

Ordering of `tickers`: reported (the reaction session of the report is inside the grid, by report date
and session), then upcoming in the live window, then the rest by mean h_norm, high to low.

The report date and session of a ticker come from its locked prediction, else the newest Alpha
Vantage calendar; where an Item 2.02 8-K qualifies (`app.api.v1.live.filed_release`) its acceptance
time replaces the calendar's date and session.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import zlib
from datetime import date, datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

from src.config import CONFIG, PROCESSED
from src.events import build_av_events
from src.live import (LIVE_END, LIVE_START, PREDICTIONS, _snapshot_problems, implied_move,
                      list_snapshots, live_calendar, snapshot_spot)
from src.tradingcal import TradingCalendar

from .. import data
from . import live as live_mod
from . import sources
from .paths import cache_dir, touch

log = logging.getLogger(__name__)
FAR_FUTURE = datetime(2100, 1, 1, tzinfo=timezone.utc)   # "no release yet" for the contamination test
MAX_STRIKE_GAP = 0.015            # "quotes" tier: strike used must be within 1.5% of the forward
# What a snapshot file that is missing, cut off or damaged raises: OSError (FileNotFoundError, gzip.BadGzipFile),
# EOFError and zlib.error (a truncated or corrupt .gz), ValueError (pandas' ParserError and EmptyDataError, a
# column `usecols` does not find, bad UTF-8) and KeyError (a log without its `ticker` column, from drop_duplicates).
# Only the two reads below sit inside the try, so a mistake in this module's own code is never swallowed.
UNREADABLE = (OSError, EOFError, zlib.error, ValueError, KeyError)
GROUP_NAMES = {"reported": "reported", "upcoming": "soon", "none": "rest"}      # grid.json names -> payload names
SESSION_ORDER = {"pre_market": 0, "intraday": 1, "after_close": 2}
TICKER_KEYS = ("report_date", "session", "reaction_day", "last_pre_session", "source", "implied_at_prediction",
               "release_utc", "calendar_report_date", "calendar_session")


def report_group(r: dict | None, in_grid: set[str]) -> str:
    """reported / upcoming / none for one ticker's report (`reports()` row or None).

    "reported" = the report's reaction session is not after the grid's last session: as far as the grid
    knows it has happened. Normally that session is a column and the cells before and after the release
    both exist. When no snapshot ran on that session (an earlier day than the last column, with no column
    of its own) the report stays "reported", and `reaction_session_index` is null: there is no
    after-release cell to read, whereas the cells before the release still are. "upcoming" (served as
    "soon") = the reaction session lies after the last column, so the release is still ahead; no report in
    the window = "none". Decided from the grid's own columns, never from today's date, so a cached grid
    cannot go stale."""
    if r is None:
        return "none"
    if r["reaction_day"] in in_grid:
        return "reported"
    return "reported" if in_grid and r["reaction_day"] < max(in_grid) else "upcoming"


def theo_move(chain: pd.DataFrame, target: date, spot: float, ticker: str) -> dict:
    """ATM straddle / forward from Cboe's theoretical values, first expiry on or after `target`."""
    if not (spot == spot and spot > 0):
        return {"note": "no valid spot price"}
    roots = chain["root"].value_counts()
    root = ticker if ticker in roots.index else (roots.index[0] if len(roots) else None)
    c = chain[chain["root"] == root].copy()
    c["expiry"] = pd.to_datetime(c["expiry"]).dt.date
    c = c[c["expiry"] >= target]
    if c.empty:
        return {"note": "no expiry on/after the next session"}
    expiry = c["expiry"].min()
    c = c[c["expiry"] == expiry]
    calls = c[c["cp"] == "C"].drop_duplicates("strike", keep="last").set_index("strike")["theo"]
    puts = c[c["cp"] == "P"].drop_duplicates("strike", keep="last").set_index("strike")["theo"]
    for k in sorted(set(calls.index) & set(puts.index), key=lambda k: (abs(k - spot), k))[:1]:
        cv, pv = float(calls.at[k]), float(puts.at[k])
        forward = k + cv - pv
        if cv > 0 and pv > 0 and forward > 0 and abs(k / forward - 1) <= MAX_STRIKE_GAP:
            return {"implied_move": (cv + pv) / forward, "expiry": expiry, "strike": k}
    return {"expiry": expiry, "note": "no theoretical value at the ATM strike"}


# ------------------------------------------------------------------------------------ report dates
def reports(cal: TradingCalendar, uni: pd.DataFrame, pred: pd.DataFrame | None = None,
            filings: pd.DataFrame | None = None, now_utc: datetime | None = None) -> dict[str, dict]:
    """One live-window report per ticker: registered predictions first, then the AV calendar.
    `now_utc` is the build time: filings accepted after it are not matched (`live.load_filings`)."""
    out: dict[str, dict] = {}
    locks: dict[str, pd.Timestamp] = {}
    if pred is None:
        pred = sources.read_strict(PREDICTIONS, ["created_at_utc", "ticker", "report_date", "expected_session",
                                                 "expected_reaction_day", "implied_move_at_prediction"],
                                   not_null=["created_at_utc", "ticker", "report_date"])
    if len(pred):
        pred = pred.sort_values("created_at_utc").drop_duplicates(["ticker", "report_date"])
        for _, r in pred.iterrows():
            if r["ticker"] in out:
                continue
            out[r["ticker"]] = {"report_date": str(r["report_date"]), "session": r["expected_session"],
                                "reaction_day": str(r["expected_reaction_day"]), "source": "predictions.csv",
                                "implied_at_prediction": None if pd.isna(r["implied_move_at_prediction"])
                                else float(r["implied_move_at_prediction"])}
            ts = pd.Timestamp(r["created_at_utc"])
            locks[r["ticker"]] = ts.tz_localize("UTC") if ts.tzinfo is None else ts.tz_convert("UTC")
    try:
        events = pd.read_csv(PROCESSED / "events.csv")
        no_8k = sorted(set(uni["ticker"]) - set(events["ticker"]))
        c = live_calendar(cal, events, build_av_events(no_8k, cal))
    except (FileNotFoundError, ValueError):
        c = pd.DataFrame()           # calendar unavailable: predictions only
    for _, r in c.iterrows():
        out.setdefault(r["ticker"], {"report_date": r["report_date"].isoformat(), "session": r["expected_session"],
                                     "reaction_day": r["expected_reaction_day"].isoformat(),
                                     "source": r["calendar_file"], "implied_at_prediction": None})
    # The SEC acceptance time of the Item 2.02 8-K is the authoritative release time (the project's
    # own rule): where a qualifying filing is on file it replaces the calendar's date and session.
    # Example: the calendar had CSCO on Nov 11, the 8-K came on Nov 12 at 21:06 UTC.
    filings = live_mod.load_filings(now_utc=now_utc) if filings is None else filings
    for t, r in out.items():
        f = live_mod.filed_release(filings, t, date.fromisoformat(r["report_date"]), locks.get(t), cal)
        if f is None:
            continue
        if f["report_date"].isoformat() != r["report_date"] or f["session"] != r["session"]:
            r["calendar_report_date"], r["calendar_session"] = r["report_date"], r["session"]
        r.update(report_date=f["report_date"].isoformat(), session=f["session"],
                 reaction_day=f["reaction_day"].isoformat(), release_utc=f["accepted_utc"],
                 source=r["source"] + " + SEC 8-K time")
    for t, r in out.items():
        rd = date.fromisoformat(r["report_date"])
        # Last session whose close comes before the release: the last "pre-report" column.
        r["last_pre_session"] = (cal.session_on_or_after(rd) if r["session"] == "after_close" and cal.is_session(rd)
                                 else cal.prev_session(date.fromisoformat(r["reaction_day"]))).isoformat()
    return out


# ------------------------------------------------------------------------------------ the grid
def read_snapshot(snap) -> tuple[pd.DataFrame, dict] | None:
    """One snapshot's log (one row per ticker) and its chain rows grouped by ticker, or None when either file
    cannot be read (`UNREADABLE`): the snapshot then counts as unusable for every ticker, so the grid falls
    back to an older readable snapshot of the same day instead of failing as a whole. The failure is logged
    here, once per call; `build_grid` calls this once per snapshot."""
    path = snap.log
    try:
        table = pd.read_csv(path).drop_duplicates("ticker", keep="last").set_index("ticker")
        path = snap.chains
        chains = pd.read_csv(path, usecols=["ticker", "root", "expiry", "cp", "strike", "bid", "ask", "theo"])
        return table, dict(tuple(chains.groupby("ticker")))
    except UNREADABLE as e:
        log.warning("snapshot file %s cannot be read, so the snapshot is skipped (%s: %s)", path, type(e).__name__, e)
        return None


def build_grid(cal: TradingCalendar | None = None, uni: pd.DataFrame | None = None,
               now_utc: datetime | None = None) -> dict:
    """The grid as a plain dict: {"meta": ..., "tickers": [...]} (the shape of design/3d/surface/grid.json)."""
    cal = cal or TradingCalendar.from_prices()
    uni = sources.universe() if uni is None else uni
    tickers = sorted(uni["ticker"])
    tech = dict(zip(uni["ticker"], uni["tech"].astype(int)))
    company = dict(zip(uni["ticker"], uni["company"]))

    by_day: dict[date, list] = {}
    started: dict[str, datetime] = {}
    for s in list_snapshots():
        if cal.is_session(s.trading_day):
            by_day.setdefault(s.trading_day, []).append(s)
            started[s.label] = s.start_utc
    sessions = sorted(by_day)

    cells: dict[str, list[dict]] = {t: [] for t in tickers}
    used: list[dict] = []
    for day in sessions:
        cands = sorted(by_day[day], reverse=True)                     # newest first
        target = cal.next_session(day)                                # front expiry must be >= this
        loaded: dict = {}

        def load(snap, loaded=loaded):
            if snap not in loaded:          # a failure is remembered too (None): its files are not read again per ticker
                loaded[snap] = read_snapshot(snap)
            return loaded[snap]

        counts: dict[str, int] = {}
        for t in tickers:
            cell = {"h_raw": None, "h_norm": None, "dte": None, "expiry": None, "iv30": None,
                    "quality": None, "snapshot": None, "null_reason": None}
            reasons = []
            # Every usable snapshot is tried with the quote rule first; Cboe's theoretical values
            # are the second tier, again newest snapshot first.
            for tier in ("quotes", "theo"):
                for snap in cands:
                    got = load(snap)
                    if got is None:                    # unreadable files: unusable for every ticker that day
                        if tier == "quotes":
                            reasons.append(f"{snap.chains.name[:7]}: unreadable")
                        continue
                    table, chains = got
                    row = table.loc[t] if t in table.index else None
                    problems = _snapshot_problems(snap, row, cal, FAR_FUTURE)
                    chain = chains.get(t)
                    if problems or chain is None:
                        if tier == "quotes":
                            reasons.append(f"{snap.chains.name[:7]}: {','.join(problems) or 'no chain rows'}")
                        continue
                    spot, _ = snapshot_spot(row, cal)
                    if tier == "quotes":
                        imp = implied_move(chain, target, spot, t)
                        if "implied_move" in imp and abs(imp["strike"] / imp["forward"] - 1) > MAX_STRIKE_GAP:
                            imp = {"note": f"only an off-the-money strike had usable quotes ({imp['strike']:g})"}
                    else:
                        imp = theo_move(chain, target, spot, t)
                    if "implied_move" not in imp:
                        reasons.append(f"{snap.chains.name[:7]} {tier}: {imp.get('note') or 'no implied move'}")
                        continue
                    dte = cal.distance(day, imp["expiry"])
                    if dte < 1:
                        continue
                    iv30 = pd.to_numeric(row.get("iv30"), errors="coerce")
                    cell.update(h_raw=round(float(imp["implied_move"]), 6),
                                h_norm=round(float(imp["implied_move"]) / math.sqrt(dte), 6), dte=int(dte),
                                expiry=imp["expiry"].isoformat(), snapshot=snap.label, quality=tier,
                                iv30=None if pd.isna(iv30) else round(float(iv30), 3))
                    counts[snap.label] = counts.get(snap.label, 0) + 1
                    break
                if cell["quality"]:
                    break
            if cell["quality"] is None:
                cell["null_reason"] = "; ".join(reasons) or "no snapshot"
            cells[t].append(cell)
        used.append({"session": day.isoformat(), "snapshots": counts})

    rep = reports(cal, uni, now_utc=now_utc)
    in_grid = {d.isoformat() for d in sessions}

    def mean_norm(t: str) -> float:
        v = [c["h_norm"] for c in cells[t] if c["h_norm"] is not None]
        return sum(v) / len(v) if v else -1.0

    def group(t: str) -> str:
        return report_group(rep.get(t), in_grid)

    def key(t: str):
        r, g = rep.get(t), group(t)
        if g == "none":
            return (2, "", 0, -mean_norm(t), t)
        return (0 if g == "reported" else 1, r["report_date"], SESSION_ORDER.get(r["session"], 1), -mean_norm(t), t)

    newest = max((started[label] for u in used for label in u["snapshots"]), default=None)
    n_cells = len(tickers) * len(sessions)
    nulls = sum(c["h_norm"] is None for cs in cells.values() for c in cs)
    n_theo = sum(c["quality"] == "theo" for cs in cells.values() for c in cs)
    return {
        "meta": {
            "generated_at_utc": sources.now_utc_str(now_utc),
            "height": "h_norm = (ATM straddle mid / parity forward, front expiry >= next session) / sqrt(trading days to expiry)",
            "unit": "fraction of price per trading day (0.02 = 2% a day)",
            "sessions": [d.isoformat() for d in sessions],
            "newest_snapshot_utc": None if newest is None else newest.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "live_window": [LIVE_START.isoformat(), LIVE_END.isoformat()],
            "snapshots_used": used,
            "order": "reported in the grid's span (by report date), then upcoming in the live window (by report date), then the rest by mean h_norm, high to low",
            "cells": {"total": n_cells, "quotes": n_cells - nulls - n_theo, "theo": n_theo, "null": nulls},
        },
        "tickers": [{
            "ticker": t, "company": company.get(t), "tech": int(tech.get(t, 0)), "group": group(t),
            **({k: rep[t][k] for k in TICKER_KEYS if k in rep[t]} if t in rep else {}),
            "h_norm": [c["h_norm"] for c in cells[t]], "h_raw": [c["h_raw"] for c in cells[t]],
            "dte": [c["dte"] for c in cells[t]], "expiry": [c["expiry"] for c in cells[t]],
            "iv30": [c["iv30"] for c in cells[t]], "quality": [c["quality"] for c in cells[t]],
            "snapshot": [c["snapshot"] for c in cells[t]],
            "null_reason": [c["null_reason"] for c in cells[t]],
        } for t in sorted(tickers, key=key)],
    }


def build_surface(now_utc: datetime | None = None, source: str = "live", cache_folder: Path | None = None):
    """The `/surface` payload (a `models.SurfacePayload`). `generated_at_utc` is when this was assembled
    or its inputs last checked; the grid itself comes from `cached_grid`. A cached grid that passes
    `well_formed` but still does not fit the payload model is rebuilt once and the cache overwritten."""
    grid = cached_grid(cache_folder=cache_folder, now_utc=now_utc)
    try:
        return surface_payload(grid, now_utc, source)
    except (ValueError, KeyError, TypeError):      # includes pydantic's ValidationError
        return surface_payload(cached_grid(cache_folder=cache_folder, refresh=True, now_utc=now_utc), now_utc, source)


def surface_payload(grid: dict, now_utc: datetime | None, source: str):
    from .models import SurfacePayload
    meta = {k: v for k, v in grid["meta"].items() if k != "generated_at_utc"}
    sessions = meta["sessions"]
    index = {d: i for i, d in enumerate(sessions)}
    newest = meta["newest_snapshot_utc"]
    covered = None if newest is None else datetime.fromisoformat(newest.replace("Z", "+00:00")).astimezone(ZoneInfo("America/New_York")).date()
    data_as_of = max((d for d in sessions if covered is not None and date.fromisoformat(d) <= covered), default=None)
    rows = []
    for t in grid["tickers"]:
        row = {**{k: None for k in TICKER_KEYS}, **t}
        row["group"] = GROUP_NAMES[t["group"]]
        row["report_session_index"] = index.get(row["report_date"])
        row["reaction_session_index"] = index.get(row["reaction_day"])
        row["last_pre_session_index"] = index.get(row["last_pre_session"])
        rows.append(row)
    return SurfacePayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source,
        "data_as_of": data_as_of, "meta": meta, "tickers": rows})


# ------------------------------------------------------------------------------------ caching
def fingerprint(now_utc: datetime | None = None) -> tuple:
    """A cheap summary of every input of the grid: (name, folder, size, mtime) of each snapshot file
    and of the prediction, SEC, calendar, event, universe and market-price files, a hash of the
    code that decides the numbers, and how many filing rows lie after the build time (those rows are not
    matched, so the same files give a different grid under another build time). Unchanged fingerprint =
    unchanged grid."""
    from src.config import AV_DIR, PRICES_DIR, SEC_FILINGS, ROOT
    files = []
    for s in list_snapshots():
        files += [s.log, s.chains]
    files += [PREDICTIONS, SEC_FILINGS, CONFIG / "universe.csv", PROCESSED / "events.csv",
              PRICES_DIR / "QQQ.csv.gz", PRICES_DIR / "SPY.csv.gz", *sorted(AV_DIR.glob("calendar_*.csv"))]
    files += sorted(AV_DIR.glob("*.json"))              # the per-company Alpha Vantage histories (no-8-K calendar rows)
    out = []
    for p in files:
        try:
            st = p.stat()
            out.append((p.name, p.parent.name, st.st_size, st.st_mtime_ns))
        except OSError:
            out.append((p.name, p.parent.name, None, None))
    code = hashlib.sha256()
    here = Path(__file__).parent                        # the v1 code that decides the numbers: this file, the filing rule, the readers
    for p in (ROOT / "src" / "live.py", ROOT / "src" / "events.py", ROOT / "src" / "tradingcal.py",
              here / "surface.py", here / "live.py", here / "sources.py"):
        code.update(p.read_bytes())
    return (tuple(out), code.hexdigest(), live_mod.filings_after(now_utc))


GRID_META_KEYS = ("sessions", "height", "unit", "live_window", "order", "snapshots_used", "cells")
GRID_ARRAYS = ("h_norm", "h_raw", "dte", "expiry", "iv30", "quality", "snapshot", "null_reason")


def _is(value, kind, *, none=False) -> bool:
    """isinstance for the grid's JSON values: None only when `none`; an int is an int (never a bool or a
    float such as 1.0); a float accepts ints but only finite numbers (NaN and infinities are rejected)."""
    if value is None:
        return none
    if kind is int:
        return isinstance(value, int) and not isinstance(value, bool)
    if kind is float:
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    return isinstance(value, kind)


def well_formed(stored, key: str) -> bool:
    """True when a cache file holds a grid `build_surface` can use for `key`: a dict with that key whose
    `grid` has a well-typed meta, and per ticker the scalar fields the payload needs (`ticker`, `company`,
    `tech`, a known `group`, the optional report fields) and one array of the right length per session
    with elements of the right type. Anything else (valid JSON of the wrong shape included, a
    hand-edited or partial file) is a miss: the grid is rebuilt and the file overwritten."""
    if not isinstance(stored, dict) or stored.get("key") != key:
        return False
    grid = stored.get("grid")
    if not isinstance(grid, dict) or not isinstance(grid.get("meta"), dict):
        return False
    meta, tickers = grid["meta"], grid.get("tickers")
    if any(k not in meta for k in GRID_META_KEYS):
        return False
    sessions = meta["sessions"]
    if not (isinstance(sessions, list) and all(_is(d, str) for d in sessions)):
        return False
    if not (_is(meta["height"], str) and _is(meta["unit"], str) and _is(meta["order"], str)
            and isinstance(meta["live_window"], list) and len(meta["live_window"]) == 2
            and all(_is(d, str) for d in meta["live_window"])
            and isinstance(meta["snapshots_used"], list)
            and all(isinstance(u, dict) and _is(u.get("session"), str) and isinstance(u.get("snapshots"), dict)
                    and all(_is(k, str) and _is(v, int) for k, v in u["snapshots"].items())
                    for u in meta["snapshots_used"])
            and isinstance(meta["cells"], dict) and all(_is(v, int) for v in meta["cells"].values())
            and _is(meta.get("newest_snapshot_utc"), str, none=True)):
        return False
    if not isinstance(tickers, list) or not tickers:
        return False
    n = len(sessions)
    elem = {"h_norm": (float, True), "h_raw": (float, True), "dte": (int, True), "iv30": (float, True),
            "expiry": (str, True), "quality": (str, True), "snapshot": (str, True), "null_reason": (str, True)}
    for t in tickers:
        if not (isinstance(t, dict) and _is(t.get("ticker"), str) and "company" in t and _is(t.get("company"), str, none=True)
                and _is(t.get("tech"), int) and t.get("group") in GROUP_NAMES):
            return False
        if any(not _is(t.get(k), str, none=True) for k in TICKER_KEYS if k != "implied_at_prediction"):
            return False
        if not _is(t.get("implied_at_prediction"), float, none=True):
            return False
        for k, (kind, none) in elem.items():
            col = t.get(k)
            if not (isinstance(col, list) and len(col) == n and all(_is(v, kind, none=none) for v in col)):
                return False
    return True


def cached_grid(cache_folder: Path | None = None, refresh: bool = False, now_utc: datetime | None = None) -> dict:
    """`build_grid()`, kept on disk keyed by `fingerprint()`: a run whose inputs did not change reads
    the file instead of rebuilding (4 s -> milliseconds). Only the newest grid is kept. A missing,
    unreadable or unwritable cache just means a rebuild; it never changes the result."""
    folder = cache_folder or cache_dir()
    key = hashlib.sha256(json.dumps(fingerprint(now_utc), default=str).encode()).hexdigest()
    path = folder / "surface-grid.json"
    try:
        stored = json.loads(path.read_text())
        if not refresh and well_formed(stored, key):
            return stored["grid"]
    except (OSError, ValueError):
        pass                                    # unreadable or not JSON: a miss
    grid = build_grid(now_utc=now_utc)
    try:
        folder.mkdir(parents=True, exist_ok=True)
        if cache_folder is None:
            touch()                                    # marks the folder with its checkout, for pruning
        tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps({"key": key, "grid": grid}, separators=(",", ":")))
        tmp.replace(path)
    except OSError:
        pass
    return grid
