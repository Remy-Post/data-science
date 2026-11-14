"""Write the site's offline copy: snapshot.json, jobs.json, the figures and the v1 payloads, for when the Mac is asleep.

    .venv/bin/python -m app.api.publish --out DIR

deploy/sync.sh runs this and copies DIR to the Oracle box, where Caddy serves it under /data/. The
site reads /api/snapshot first and falls back to /data/snapshot.json (V0); V1 reads /api/v1/* and falls
back to /data/v1/*.json: meta, live, companies, events, validation, surface, health and
companies/<TICKER>.json, the same bytes the API serves with `"source": "static"`. The v1 files are
built in memory first and then written one by one (tmp file + rename), so a failing v1 build writes
nothing and never blocks the V0 files, which are written first and exactly as before.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

from src.config import FIGURES

from .data import snapshot
from .jobs import public_jobs
from .v1 import companies, live, sources, surface, tables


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
    try:
        publish_v1(out)
    except Exception as e:      # noqa: BLE001 - the V0 copy above is complete; V1 must not take it down
        print(f"v1 static copy skipped: {type(e).__name__}: {e}", file=sys.stderr)
    return out / "snapshot.json"


def build_v1(now_utc: datetime | None = None) -> dict[str, str]:
    """Every v1 payload as JSON text keyed by its path under `v1/` ('meta.json', 'companies/AAPL.json', ...)."""
    now_utc = now_utc or datetime.now(timezone.utc)
    kw = {"now_utc": now_utc, "source": "static"}
    lv = live.build_live(**kw)
    events, unmeasured = sources.event_table()
    sf = surface.build_surface(**kw)
    files = {
        "meta.json": tables.build_meta(lv, **kw),
        "live.json": lv,
        "companies.json": companies.build_companies(lv, events=events, **kw),
        "events.json": tables.build_events(events, unmeasured, **kw),
        "validation.json": tables.build_validation(**kw),
        "surface.json": sf,
        "health.json": tables.build_health(**kw),
    }
    for ticker in sorted(sources.universe()["ticker"]):
        files[f"companies/{ticker}.json"] = companies.build_company(ticker, lv, sf, events, **kw)
    return {name: model.model_dump_json() for name, model in files.items()}


def publish_v1(out: Path, now_utc: datetime | None = None) -> list[Path]:
    """Write the v1 payloads under `out/v1/`, atomically per file. Returns the paths written."""
    files = build_v1(now_utc)           # all built before the first byte is written
    written = []
    for name, text in files.items():
        path = out / "v1" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(text)
        tmp.replace(path)
        written.append(path)
    return written


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True)
    print(publish(parser.parse_args(argv).out))


if __name__ == "__main__":
    main()
