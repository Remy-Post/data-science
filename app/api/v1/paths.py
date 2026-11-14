"""Where v1 keeps what is expensive to rebuild between runs. Standard library only: `app.api.publish`
imports this even when the rest of app/api/v1 cannot be imported.

    .venv/bin/python -m app.api.v1.paths      # prints this checkout's cache folder
"""
from __future__ import annotations

import hashlib
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]          # the repository this code runs from


def cache_base() -> Path:
    """The per-user cache folder: EARNINGS_CACHE_DIR, else ~/Library/Caches/earnings on macOS, else
    $XDG_CACHE_HOME/earnings (default ~/.cache/earnings). Never inside a repository."""
    env = os.environ.get("EARNINGS_CACHE_DIR")
    if env:
        return Path(env)
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Caches" / "earnings"
    return Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "earnings"


def cache_dir(root: Path | None = None) -> Path:
    """This checkout's own cache folder: `cache_base()/<repo name>-<hash of the repository root>`.

    The row-count record, the last-good v1 copy and the surface grid describe one checkout's files. Keyed
    by the root, a run from another checkout (a branch worktree with fewer rows, the deploy mirror) can
    neither trip this one's guards nor overwrite its last-good copy."""
    root = Path(root or ROOT).resolve()
    return cache_base() / f"{root.name}-{hashlib.sha256(str(root).encode()).hexdigest()[:12]}"


if __name__ == "__main__":
    print(cache_dir())
