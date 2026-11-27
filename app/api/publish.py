"""Write the site's offline copy: snapshot.json, jobs.json and the figures, for when the Mac is asleep.

    .venv/bin/python -m app.api.publish --out DIR

deploy/push-snapshot.sh runs this and copies DIR to the Oracle box, where Caddy serves it under
/data/. The site reads /api/snapshot first and falls back to /data/snapshot.json.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

from src.config import FIGURES

from .data import snapshot
from .jobs import public_jobs


def publish(out: Path) -> Path:
    """Write the offline copy into `out` and return the path of its snapshot.json.

    The copy is `snapshot.json` (marked `source: "static"`, runs disabled), `jobs.json` (the job list with no
    runs) and `figures/*.png`. Both JSON files are written under a `.tmp` name and renamed into place, so an
    interrupted run never leaves a truncated file behind."""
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
    return out / "snapshot.json"


def main(argv: list[str] | None = None) -> None:
    """Command line: `python -m app.api.publish --out DIR`. Prints the path of the snapshot.json it wrote."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True)
    print(publish(parser.parse_args(argv).out))


if __name__ == "__main__":
    main()
