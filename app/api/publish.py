"""Write the site's offline copy: snapshot.json, jobs.json, the figures and the v1 payloads, for when the Mac is asleep.

    .venv/bin/python -m app.api.publish --out DIR

deploy/sync.sh runs this and copies DIR to the Oracle box, where Caddy serves it under /data/. The
site reads /api/snapshot first and falls back to /data/snapshot.json (V0); V1 reads /api/v1/* and falls
back to /data/v1/*.json: meta, live, companies, events, validation, surface, health and
companies/<TICKER>.json, the same bytes the API serves with `"source": "static"`.

The V0 files are written first and exactly as before. The v1 step is guarded end to end (its imports
too): whatever goes wrong in it, this command still exits 0 so the V0 upload is never stopped. What
happens instead:
  * the v1 payloads are all built in memory before the first v1 file is written, then written one by
    one (tmp file + rename);
  * `v1/_status.json` says whether this run's v1 copy is good: {"ok", "checked_at_utc", "stale",
    "last_good_at_utc", "error"} (error = class name and a short message without paths);
  * after a good run the v1 files are also kept under the user cache directory (`app.api.v1.paths`,
    never in the repository); after a failed run they are copied from there into DIR/v1 with
    "ok": false and "stale": true, so the site still has a v1 copy and can see how old it is.
The implied-move grid, the slow part, is cached on disk keyed by its inputs, so a run whose snapshot
files did not change does not rebuild it.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

from src.config import FIGURES

from .data import snapshot
from .jobs import public_jobs

LAST_GOOD = "v1-last-good"
STATUS = "_status.json"


def publish(out: Path) -> Path:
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
    """Class name and a short message with every path-like piece removed."""
    msg = re.sub(r"(?:[A-Za-z]:)?[\\/][^\s'\"]+", "<path>", str(e)).strip()
    return f"{type(e).__name__}: {msg}"[:200] if msg else type(e).__name__


def write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text)
    tmp.replace(path)


def build_v1(now_utc: datetime | None = None) -> dict[str, str]:
    """Every v1 payload as JSON text keyed by its path under `v1/` ('meta.json', 'companies/AAPL.json', ...)."""
    from .v1 import companies, live, sources, surface, tables      # imported here: see the module docstring
    now_utc = now_utc or datetime.now(timezone.utc)
    kw = {"now_utc": now_utc, "source": "static"}
    lv = live.build_live(**kw)
    events, unmeasured = sources.event_table()
    sf = surface.build_surface(**kw)
    shared = companies.Shared()                                   # calendar, universe, prices: loaded once
    files = {
        "meta.json": tables.build_meta(lv, **kw),
        "live.json": lv,
        "companies.json": companies.build_companies(lv, events=events, shared=shared, **kw),
        "events.json": tables.build_events(events, unmeasured, **kw),
        "validation.json": tables.build_validation(**kw),
        "surface.json": sf,
        "health.json": tables.build_health(**kw),
    }
    for ticker in sorted(shared.uni.index):
        files[f"companies/{ticker}.json"] = companies.build_company(ticker, lv, sf, events, shared=shared, **kw)
    return {name: model.model_dump_json() for name, model in files.items()}


def publish_v1(out: Path, now_utc: datetime | None = None) -> list[Path]:
    """Build and write the v1 payloads under `out/v1/` (atomically per file); raises on any failure,
    before the first byte is written if the failure is in the build. Returns the paths written."""
    files = build_v1(now_utc)
    written = []
    for name, text in files.items():
        write_atomic(out / "v1" / name, text)
        written.append(out / "v1" / name)
    return written


def write_v1(out: Path, now_utc: datetime | None = None) -> bool:
    """The guarded v1 step of `publish`: never raises. True when the v1 copy is fresh."""
    stamp = now_str(now_utc)
    status = {"ok": False, "checked_at_utc": stamp, "stale": False, "last_good_at_utc": None, "error": None}
    try:
        from .v1.paths import cache_dir
        keep = cache_dir() / LAST_GOOD
    except Exception:                                  # noqa: BLE001 - even this must not stop the V0 copy
        keep = None
    try:
        publish_v1(out, now_utc)
        status.update(ok=True, last_good_at_utc=stamp)
        write_atomic(out / "v1" / STATUS, json.dumps(status, indent=1) + "\n")
        _remember(out / "v1", keep)
        return True
    except Exception as e:                             # noqa: BLE001 - including ImportError of the v1 package
        status["error"] = error_summary(e)
        print(f"v1 static copy not refreshed: {status['error']}", file=sys.stderr)
    for p in list((out / "v1").rglob("*.tmp")) if (out / "v1").exists() else []:
        p.unlink(missing_ok=True)
    try:
        if keep is not None and (keep / STATUS).exists():          # fall back to the last good copy, marked stale
            good = json.loads((keep / STATUS).read_text())
            shutil.copytree(keep, out / "v1", dirs_exist_ok=True)
            status.update(stale=True, last_good_at_utc=good.get("last_good_at_utc"))
        write_atomic(out / "v1" / STATUS, json.dumps(status, indent=1) + "\n")
    except Exception as e:                             # noqa: BLE001
        print(f"v1 status not written: {error_summary(e)}", file=sys.stderr)
    return False


def _remember(v1: Path, keep: Path | None) -> None:
    """Keep this run's v1 files as the last good copy (best effort; a cache problem is not a failure)."""
    if keep is None:
        return
    try:
        tmp = keep.with_name(keep.name + ".new")
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(v1, tmp)
        shutil.rmtree(keep, ignore_errors=True)
        tmp.replace(keep)
    except OSError as e:
        print(f"v1 last-good copy not kept: {error_summary(e)}", file=sys.stderr)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True)
    print(publish(parser.parse_args(argv).out))


if __name__ == "__main__":
    main()
