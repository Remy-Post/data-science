"""Where v1 keeps what is expensive to rebuild between runs. Standard library only: `app.api.publish`
imports this even when the rest of app/api/v1 cannot be imported."""
from __future__ import annotations

import os
import sys
from pathlib import Path


def cache_dir() -> Path:
    """A user cache directory, never inside the repository (the deploy mirror is hard-reset and
    `data/` is tracked). EARNINGS_CACHE_DIR, else ~/Library/Caches/earnings on macOS, else
    $XDG_CACHE_HOME/earnings (default ~/.cache/earnings)."""
    env = os.environ.get("EARNINGS_CACHE_DIR")
    if env:
        return Path(env)
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Caches" / "earnings"
    return Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "earnings"
