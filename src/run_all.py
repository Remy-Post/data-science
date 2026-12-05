"""Reproduce the results offline: `python -m src.run_all [--rebuild]`.

Steps, in order, each a subprocess of the current interpreter:
  1-4  src.events, src.labels, src.fundamentals, src.features (only with --rebuild; they
       rewrite data/processed, which is the final Nov 4 build and is skipped by default)
  5    src.evaluate --final   validation tables and figures, then the one test-set run
  6    src.live score         skipped while src.live has no `score` subcommand
  7    every notebooks/*.ipynb, executed in place
The run stops at the first failing step and exits with that step's code.
"""
from __future__ import annotations

import argparse
import glob
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PY = sys.executable

REBUILD_STEPS = [
    ("src.events", [PY, "-m", "src.events"]),
    ("src.labels", [PY, "-m", "src.labels"]),
    ("src.fundamentals", [PY, "-m", "src.fundamentals"]),
    ("src.features", [PY, "-m", "src.features"]),
]


def live_has_score() -> bool:
    """True when `python -m src.live --help` lists `score` among the subcommands."""
    out = subprocess.run([PY, "-m", "src.live", "--help"], cwd=ROOT,
                         capture_output=True, text=True).stdout
    return re.search(r"\{[^}]*\bscore\b[^}]*\}", out) is not None


def build_steps(rebuild: bool) -> list[tuple[str, list[str] | None, str]]:
    """Return (name, command, skip reason) per step; command is None for a skipped step."""
    steps = [(name, cmd, "") for name, cmd in REBUILD_STEPS] if rebuild else []
    if not rebuild:
        print("data/processed is the final Nov 4 build; skipping events, labels, "
              "fundamentals, features (use --rebuild to regenerate).")
    steps.append(("src.evaluate --final (validation, then test set)",
                  [PY, "-m", "src.evaluate", "--final"], ""))
    if live_has_score():
        steps.append(("src.live score", [PY, "-m", "src.live", "score"], ""))
    else:
        steps.append(("src.live score", None, "src.live has no score subcommand yet"))
    notebooks = sorted(glob.glob(str(ROOT / "notebooks" / "*.ipynb")))
    if not notebooks:
        steps.append(("notebooks", None, "no notebooks/*.ipynb"))
    for nb in notebooks:
        steps.append((f"notebook {Path(nb).name}",
                      [PY, "-m", "nbconvert", "--to", "notebook", "--execute", "--inplace", nb], ""))
    return steps


def main(argv: list[str] | None = None) -> int:
    """`python -m src.run_all [--rebuild | --skip-rebuild]`: run every step, stop on failure."""
    parser = argparse.ArgumentParser(description="Run the offline pipeline end to end.")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--rebuild", dest="rebuild", action="store_true",
                       help="also rebuild data/processed from the committed raw data")
    group.add_argument("--skip-rebuild", dest="rebuild", action="store_false",
                       help="use the Nov 4 build in data/processed (default)")
    parser.set_defaults(rebuild=False)
    args = parser.parse_args(argv)

    for name, cmd, reason in build_steps(args.rebuild):
        if cmd is None:
            print(f"== {name}: skipped: {reason}")
            continue
        print(f"== {name}: {' '.join(cmd[1:])}", flush=True)
        code = subprocess.run(cmd, cwd=ROOT).returncode
        if code:
            print(f"== {name}: failed with exit code {code}", file=sys.stderr)
            return code
    print("== done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
