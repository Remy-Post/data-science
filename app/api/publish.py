"""Write the site's offline copy: snapshot.json, jobs.json, the figures and the v1 payloads, for when the Mac is asleep.

    .venv/bin/python -m app.api.publish --out DIR

deploy/sync.sh runs this and copies DIR to the Oracle box, where Caddy serves it under /data/. The
site reads /api/snapshot first and falls back to /data/snapshot.json (V0); V1 reads /api/v1/* and falls
back to /data/v1/*.json: meta, live, companies, events, validation, report, surface, health and
companies/<TICKER>.json, the same bytes the API serves with `"source": "static"`.

The V0 files are written first and exactly as before. The v1 step is guarded end to end (its imports
too): whatever goes wrong in it, this command still exits 0 so the V0 upload is never stopped. What
happens instead:
  * the v1 payloads are all built in memory before the first v1 file is written, then written one by
    one (tmp file + rename);
  * `v1/_status.json` says whether this run's v1 copy is good: {"ok", "checked_at_utc", "stale",
    "last_good_at_utc", "error"} (error = class name and a short message without paths);
  * after a good run the v1 files are also kept in this checkout's user cache folder (`app.api.v1.paths`,
    never in the repository), and the row-guard record is advanced only when that copy was kept (a failed
    copy leaves the old record, which still matches the old copy); after a failed run the kept files are
    copied from there into DIR/v1 with "ok": false and "stale": true, so the site still has a v1 copy and
    can see how old it is.
The implied-move grid, the slow part, is cached on disk keyed by its inputs, so a run whose snapshot
files did not change does not rebuild it.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from src.config import FIGURES

from .data import snapshot
from .jobs import public_jobs

LAST_GOOD = "v1-last-good"
STATUS = "_status.json"


def publish(out: Path) -> Path:
    """Write the offline copy into `out` and return the path of its snapshot.json.

    The copy is `snapshot.json` (marked `source: "static"`, runs disabled), `jobs.json` (the job list with no
    runs) and `figures/*.png`, then the v1 copy (`write_v1`). Both JSON files are written under a `.tmp` name
    and renamed into place, so an interrupted run never leaves a truncated file behind."""
    out.mkdir(parents=True, exist_ok=True)
    (out / "figures").mkdir(exist_ok=True)
    body = {**snapshot(), "source": "static", "runs_enabled": False}
    tmp = out / "snapshot.json.tmp"
    tmp.write_text(json.dumps(body, separators=(",", ":")))
    tmp.replace(out / "snapshot.json")
    # The Runs page lists the jobs (disabled) from this file while /api is unreachable.
    jobs = out / "jobs.json.tmp"
    jobs.write_text(json.dumps({"jobs": public_jobs(), "runs": [], "runs_enabled": False}, separators=(",", ":")))
    jobs.replace(out / "jobs.json")
    for png in FIGURES.glob("*.png"):
        shutil.copy2(png, out / "figures" / png.name)
    write_v1(out)
    return out / "snapshot.json"


# ------------------------------------------------------------------------------------ v1
def now_str(now: datetime | None = None) -> str:
    return (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")


def error_summary(e: BaseException) -> str:
    """Class name and a short message that never carries a path: this text is published in `_status.json`.

    Known roots (this repository, home, working and temp directories, the cache folder, the Python
    prefix) are replaced first, so a path with spaces ("Data Science") goes whole; then a quoted absolute
    path is cut at its closing quote, and any other absolute path (or `<path>` followed by more path) to
    the end of the line, since where an unquoted path with spaces ends cannot be told.
    """
    try:
        return _error_summary(e)
    except Exception:                                       # noqa: BLE001 - the summary must never raise
        return type(e).__name__


_SCHEME = r"[a-z][a-z0-9+.\-]*://"
MESSAGE_LIMIT = 1000        # characters of an error message that are scrubbed; the published summary is 200 at most


def _cap(msg: str) -> str:
    """`msg` cut at MESSAGE_LIMIT characters. When the cut falls inside a quoted URL or an angle-bracket one,
    its closing delimiter is lost and the scrubbing patterns, which look for it, would leave the text after
    the URL's first space visible; so everything from that unterminated opening quote or `<` is dropped."""
    if len(msg) <= MESSAGE_LIMIT:
        return msg
    msg = msg[:MESSAGE_LIMIT]
    opens = [m.start() for m in (re.search(rf"(['\"]){_SCHEME}(?:(?!\1).)*\Z", msg, flags=re.I | re.S),
                                 re.search(rf"<{_SCHEME}[^>]*\Z", msg, flags=re.I)) if m]
    return msg[:min(opens)] if opens else msg


def _scrub_urls(msg: str) -> str:
    """Replace every URL with `<url>`, without leaking a tail and without leaving a stray quote.

    In order: a quoted URL goes to its closing quote (spaces inside included); an angle-bracket URL to its
    `>`; a `file://` URL (a path, so possibly with spaces) to the end of the line; any other URL to the next
    whitespace, so `https://h/a)?token=SECRET` is gone whole. Only closing punctuation that ends such a run
    (`)`, `]`, `>`, a quote, `.`, `,`, `;`, `:`) is kept, since it belongs to the sentence.

    Quadratic on an adversarial message (`http://` and 32,000 dots took 5 s), so the message is cut at
    MESSAGE_LIMIT characters first (`_cap`); what lies beyond could never reach the 200-character summary."""
    msg = _cap(msg)
    msg = re.sub(rf"(['\"]){_SCHEME}.*?\1", r"\1<url>\1", msg, flags=re.I)
    msg = re.sub(rf"<{_SCHEME}[^>\n]*>", "<url>", msg, flags=re.I)
    msg = re.sub(r"\bfile://[^\n]*", "<url>", msg, flags=re.I)
    return re.sub(rf"\b{_SCHEME}\S*?([)\]>\"'.,;:]*)(?=\s|$)", r"<url>\1", msg, flags=re.I)


def _error_summary(e: BaseException) -> str:
    msg = _cap(str(e))                                      # before any pattern runs: see `_scrub_urls`
    try:
        cwd = os.getcwd()                                   # raises when the working directory was deleted
    except OSError:
        cwd = ""
    roots = {str(Path(__file__).resolve().parents[2]), str(Path.home()), cwd, tempfile.gettempdir(),
             sys.prefix, sys.base_prefix}
    try:
        from .v1.paths import cache_dir
        roots.add(str(cache_dir()))
    except Exception:                                       # noqa: BLE001
        pass
    msg = _scrub_urls(msg)                                                                  # URLs (any case) are not paths
    for root in sorted(roots | {os.path.realpath(r) for r in roots if r}, key=len, reverse=True):
        if len(root) > 1:
            msg = msg.replace(root, "<path>")
    msg = re.sub(r"""(['"])(?:<path>|(?:[A-Za-z]:)?[\\/]).*?\1""", r"\1<path>\1", msg)       # quoted: to the closing quote
    msg = re.sub(r"<path>[\\/][^\n]*", "<path>", msg)                                       # a known root plus more path
    msg = re.sub(r"(?<![\w.>])(?:[A-Za-z]:)?[\\/][^\n]*", "<path>", msg)                    # any other absolute path
    msg = re.sub(r"(?<!\w)[\w.\-]+(?:[\\/][\w.\-]+){2,}", "<path>", msg).strip()           # relative, 3+ segments
    return f"{type(e).__name__}: {msg}"[:200] if msg else type(e).__name__


def write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text)
    tmp.replace(path)


class V1Files(dict):
    """The v1 payloads (path under `v1/` -> JSON text) plus `record`, the row-guard record that goes with
    them: it is written only after the whole copy has been written and kept (`write_v1`), never earlier,
    so the record can never be ahead of the last-good copy."""
    record: dict | None = None


def build_v1(now_utc: datetime | None = None) -> V1Files:
    """Every v1 payload as JSON text keyed by its path under `v1/` ('meta.json', 'companies/AAPL.json', ...)."""
    from .v1 import companies, live, sources, surface, tables      # imported here: see the module docstring
    now_utc = now_utc or datetime.now(timezone.utc)
    kw = {"now_utc": now_utc, "source": "static"}
    lv, record = live.build_live_pending(**kw)
    events, unmeasured = sources.event_table()
    sf = surface.build_surface(**kw)
    shared = companies.Shared()                                   # calendar, universe, prices: loaded once
    files = {
        "meta.json": tables.build_meta(lv, **kw),
        "live.json": lv,
        "companies.json": companies.build_companies(lv, events=events, shared=shared, **kw),
        "events.json": tables.build_events(events, unmeasured, **kw),
        "validation.json": tables.build_validation(events=events, **kw),
        "report.json": tables.build_report(events=events, **kw),
        "surface.json": sf,
        "health.json": tables.build_health(**kw),
    }
    for ticker in sorted(shared.uni.index):
        files[f"companies/{ticker}.json"] = companies.build_company(ticker, lv, sf, events, shared=shared, **kw)
    out = V1Files({name: model.model_dump_json() for name, model in files.items()})
    out.record = record
    return out


def publish_v1(out: Path, now_utc: datetime | None = None) -> V1Files:
    """Build and write the v1 payloads under `out/v1/` (atomically per file); raises on any failure,
    before the first byte is written if the failure is in the build. Returns the files (and their record)."""
    files = build_v1(now_utc)
    for name, text in files.items():
        write_atomic(out / "v1" / name, text)
    return files


def write_v1(out: Path, now_utc: datetime | None = None) -> bool:
    """The guarded v1 step of `publish`: never raises. True when the v1 copy is fresh.

    On success: the files, then `_status.json` (ok), then the last-good copy in the cache folder. On
    failure, three independent guarded steps: restore the last-good files (whether or not their old
    status is readable), read when that copy was good, write the new `_status.json`; one failing does
    not prevent the others.
    """
    stamp = now_str(now_utc)
    status = {"ok": False, "checked_at_utc": stamp, "stale": False, "last_good_at_utc": None, "error": None}
    try:
        from .v1.paths import cache_dir
        keep = cache_dir() / LAST_GOOD
    except Exception:                                  # noqa: BLE001 - even this must not stop the V0 copy
        keep = None
    try:
        files = publish_v1(out, now_utc)
    except Exception as e:                             # noqa: BLE001 - including ImportError of the v1 package
        status["error"] = error_summary(e)
        print(f"v1 static copy not refreshed: {status['error']}", file=sys.stderr)
    else:
        status.update(ok=True, last_good_at_utc=stamp)
        _write_status(out, status)
        kept = _remember(out / "v1", keep)
        _finish(getattr(files, "record", None) if kept else None)    # the record never gets ahead of the last-good copy
        return True
    for p in list((out / "v1").rglob("*.tmp")) if (out / "v1").exists() else []:
        p.unlink(missing_ok=True)
    if keep is not None:
        try:                                           # step 1: the stale files, status or no status
            if keep.is_dir():
                shutil.copytree(keep, out / "v1", dirs_exist_ok=True)
                status["stale"] = True
        except Exception as e:                         # noqa: BLE001
            print(f"v1 last-good copy not restored: {error_summary(e)}", file=sys.stderr)
        try:                                           # step 2: when was that copy good (unknown if its status is damaged)
            good = json.loads((keep / STATUS).read_text())
            at = good.get("last_good_at_utc")
            status["last_good_at_utc"] = at if isinstance(at, str) else None
        except Exception:                              # noqa: BLE001
            pass
    _write_status(out, status)                         # step 3
    return False


def _finish(record: dict | None) -> None:
    """After a fully written and kept copy: write its row-guard record and drop the cache folders of
    checkouts that no longer exist. Best effort."""
    try:
        if record:
            from .v1 import sources
            sources.record_rows(record)
        from .v1 import paths
        paths.prune()
    except Exception as e:                             # noqa: BLE001
        print(f"v1 cache housekeeping skipped: {error_summary(e)}", file=sys.stderr)


def _write_status(out: Path, status: dict) -> None:
    try:
        write_atomic(out / "v1" / STATUS, json.dumps(status, indent=1) + "\n")
    except Exception as e:                             # noqa: BLE001
        print(f"v1 status not written: {error_summary(e)}", file=sys.stderr)


def _remember(v1: Path, keep: Path | None) -> bool:
    """Keep this run's v1 files as the last good copy. True when the copy is in place; a cache problem is
    not a failure of the publish run, but it is reported to the caller, which then does not advance the
    row-guard record (the record must never get ahead of the last-good copy)."""
    if keep is None:
        return False
    try:
        from .v1 import paths
        paths.touch()                                       # marks the folder with its checkout, for pruning
        tmp = keep.with_name(keep.name + ".new")
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(v1, tmp)
        shutil.rmtree(keep, ignore_errors=True)
        tmp.replace(keep)
        return True
    except Exception as e:                             # noqa: BLE001
        print(f"v1 last-good copy not kept: {error_summary(e)}", file=sys.stderr)
        return False


def main(argv: list[str] | None = None) -> None:
    """Command line: `python -m app.api.publish --out DIR`. Prints the path of the snapshot.json it wrote."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True)
    print(publish(parser.parse_args(argv).out))


if __name__ == "__main__":
    main()
